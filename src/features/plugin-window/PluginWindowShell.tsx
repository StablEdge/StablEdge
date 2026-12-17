import { AlertTriangle } from "../../shared/ui/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../platform/log";
import {
  bootstrapPluginWindow,
  closeCurrentWindow,
  type PluginWindowBootstrap,
} from "../../platform/pluginWindows";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { mapAvailablePluginWorkspaces } from "../plugin-workspace/pluginWorkspaceCatalog";
import { loadPluginMessages, pluginLabel } from "../plugin-workspace/pluginWorkspaceLabels";
import { PLUGIN_SURFACE_KIND, PluginSurfaceHost } from "../plugin-workspace/surface";
import { ChipDragPreviewLayer } from "./chipDrag/ChipDragPreviewLayer";
import { PLUGIN_WINDOW_LOG_TAG } from "./constants";
import { createPluginWindowBridgeHandler } from "./pluginWindowBridgeHandler";
import { isTransparentFramelessWindow } from "./pluginWindowCapabilities";
import { PluginWindowFrame } from "./PluginWindowFrame";
import { PluginWindowNotices, PluginWindowPositionBadge } from "./PluginWindowNotices";
import { useShellPluginWindowBridge } from "./usePluginWindowBridge";
import { transparentFrameStyle, useTransparentDocument } from "./transparentDocument";
import { publicWindowCapabilities } from "./windowBridgeMethods";
import {
  closeWithFade,
  pluginWindowFadeStyle,
  revealPluginWindow,
  usePluginWindowFadePhase,
  usePluginWindowReveal,
} from "./windowFade";

// plugin-window-bg: allow — 错误占位只允许一张居中的主题色圆角小卡片，不铺满窗口、不用黑色。
const FAILURE_CARD_CLASS =
  "flex max-w-[16rem] flex-col items-center gap-2 rounded-lg border border-line bg-surface-elevated p-4 text-center";
const FULL_WINDOW_CENTER_CLASS = "flex h-screen w-screen items-center justify-center";
const TRANSPARENT_FRAME_CLASS = "relative h-full w-full border-0";

type ShellState =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; bootstrap: PluginWindowBootstrap };

function requestClose(): void {
  void closeWithFade(closeCurrentWindow).catch((error: unknown) => {
    logger.warn(`${PLUGIN_WINDOW_LOG_TAG} close failed`, { error: String(error) });
  });
}

/**
 * 插件窗口壳页（label `plugin-window-*`）：bootstrap 一次拿会话、能力与所属插件记录，
 * 再用与侧栏一致的第一层能力校验挂 {@link PluginSurfaceHost}（surfaceKind = window）。
 *
 * definition 只在 bootstrap 时取一次：插件停用 / 卸载 / 升级 / 权限变更时宿主会先
 * `close_for_plugin` 关掉窗口，不需要前端刷新。
 */
export function PluginWindowShell() {
  const { t } = useTranslation("workspace");
  const [state, setState] = useState<ShellState>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    void bootstrapPluginWindow()
      .then((bootstrap) => alive && setState({ status: "ready", bootstrap }))
      .catch((error: unknown) => {
        logger.warn(`${PLUGIN_WINDOW_LOG_TAG} bootstrap failed`, { error: String(error) });
        if (alive) setState({ status: "failed" });
      });
    return () => {
      alive = false;
    };
  }, []);

  // 启动失败立即显示错误卡片；其余情况等内容就绪，最多等到就绪上限。
  usePluginWindowReveal(state.status === "failed");
  const phase = usePluginWindowFadePhase();

  return (
    <div style={pluginWindowFadeStyle(phase)} data-plugin-window-fade={phase}>
      {state.status === "ready" ? (
        <PluginWindowContent bootstrap={state.bootstrap} />
      ) : (
        // bootstrap 前还不知道是不是透明无框窗口：加载期间一个像素也不画，失败只画居中小卡片。
        <div
          className={FULL_WINDOW_CENTER_CLASS}
          data-plugin-window-shell={state.status}
          aria-busy={state.status === "loading"}
          aria-label={state.status === "loading" ? t("pluginWindow.loading") : undefined}
        >
          {state.status === "failed" && <ShellFailure message={t("pluginWindow.openFailed")} />}
        </div>
      )}
    </div>
  );
}

function ShellFailure({ message }: { message: string }) {
  const { t } = useTranslation("workspace");
  return (
    <div className={FAILURE_CARD_CLASS} data-plugin-window-failed>
      <AlertTriangle size={20} className="text-warning" />
      <p className="text-body text-fg">{message}</p>
      <CloseButton label={t("pluginWindow.close")} />
    </div>
  );
}

function CloseButton({ label }: { label: string }) {
  return (
    <button
      type="button"
      onClick={requestClose}
      data-plugin-window-close-button
      className="rounded-md px-3 py-1 text-caption text-fg-secondary hover:bg-surface-hover"
    >
      {label}
    </button>
  );
}

function PluginWindowContent({ bootstrap }: { bootstrap: PluginWindowBootstrap }) {
  const { t, i18n } = useTranslation("workspace");
  const isDark = useThemeStore(selectIsDark);
  const [title, setTitle] = useState(bootstrap.title);
  const [crashed, setCrashed] = useState(false);
  const [bridgeReady, setBridgeReady] = useState(false);
  const latest = useRef({ isDark, t, language: i18n.language });
  latest.current = { isDark, t, language: i18n.language };

  const definition = useMemo(
    () =>
      mapAvailablePluginWorkspaces([bootstrap.plugin]).find(
        (item) => item.workspace.id === bootstrap.workspace_id,
      ) ?? null,
    [bootstrap],
  );

  useShellPluginWindowBridge(
    { capabilities: () => bootstrap.capabilities, onTitle: setTitle },
    bootstrap.session.instance_id,
  );

  const handler = useMemo(
    () =>
      definition
        ? createPluginWindowBridgeHandler({
            bootstrap,
            definition,
            pendingWorkerRequests: new Set<string>(),
            language: () => latest.current.language,
            isDark: () => latest.current.isDark,
            filesLabels: () => ({
              exportTitle: latest.current.t("pluginWorkspace.files.exportTitle"),
              openTitle: latest.current.t("pluginWorkspace.files.openTitle"),
              allowedFilesFilter: latest.current.t("pluginWorkspace.files.allowedFiles"),
            }),
            onTitle: setTitle,
            onBridgeReady: () => setBridgeReady(true),
          })
        : null,
    [bootstrap, definition],
  );

  const loadLocaleBundle = useCallback(
    (language: string) =>
      definition
        ? loadPluginMessages(definition, language)
        : Promise.resolve({ locale: language, messages: {} }),
    [definition],
  );

  const initialContext = useMemo(
    () => ({
      window_handle: bootstrap.window_handle,
      window_id: bootstrap.window_id,
      capabilities: publicWindowCapabilities(bootstrap.capabilities),
      ...(bootstrap.layout_id ? { layout_id: bootstrap.layout_id } : {}),
    }),
    [bootstrap],
  );

  const { capabilities } = bootstrap;
  const pluginName = definition ? pluginLabel(definition, i18n.language) : bootstrap.plugin_id;
  const clear = isTransparentFramelessWindow(capabilities);
  useTransparentDocument(clear);
  // 插件 ready（或页面不可用 / 崩溃，要让用户看到卡片）后显示窗口。
  const contentReady = bridgeReady || crashed || !definition || !handler;
  useEffect(() => {
    if (contentReady) revealPluginWindow();
  }, [contentReady]);

  return (
    <PluginWindowFrame
      chrome={capabilities.chrome}
      transparent={capabilities.transparent}
      title={title}
      onClose={requestClose}
    >
      {definition && handler ? (
        <PluginSurfaceHost
          pluginId={bootstrap.plugin_id}
          workspaceId={bootstrap.workspace_id}
          instanceId={bootstrap.session.instance_id}
          surfaceKind={PLUGIN_SURFACE_KIND.WINDOW}
          nonce={bootstrap.session.nonce}
          url={bootstrap.session.url}
          bridgeVersion={definition.workspace.bridge_version}
          title={title}
          handler={handler}
          initialContext={initialContext}
          loadLocaleBundle={loadLocaleBundle}
          onCrash={() => setCrashed(true)}
          className="relative h-full w-full"
          crashCardClassName={FAILURE_CARD_CLASS}
          {...(clear
            ? {
                frameClassName: TRANSPARENT_FRAME_CLASS,
                frameStyle: transparentFrameStyle(isDark, bridgeReady),
              }
            : {})}
        />
      ) : (
        <div className="flex h-full items-center justify-center">
          <ShellFailure message={t("pluginWindow.unavailable")} />
        </div>
      )}
      {crashed && (
        <div className="absolute inset-x-0 bottom-6 flex justify-center">
          <CloseButton label={t("pluginWindow.close")} />
        </div>
      )}
      {capabilities.position && <PluginWindowPositionBadge pluginName={pluginName} />}
      <PluginWindowNotices bootstrap={bootstrap} pluginName={pluginName} />
      <ChipDragPreviewLayer />
    </PluginWindowFrame>
  );
}
