import { AlertTriangle, Loader2 } from "../../shared/ui/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginEditorSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_PROTOCOL_VERSION,
} from "../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../platform/commands";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { closePluginWorkspace } from "../../platform/pluginWorkspace";
import { useEditorStore, type FileEditorTab } from "../../stores/editorStore";
import { markFileTabDirty } from "../../stores/editorFileDirty";
import { registerPluginEditorSaveRequester } from "./pluginEditorSaveChannel";
import {
  forgetPluginDocumentStamp,
  recordPluginDocumentStamp,
  usePluginEditorReloadStore,
} from "./pluginEditorDiskWatch";
import type { PluginSurfaceHandle } from "../plugin-workspace/surface/pluginSurfaceTypes";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { PLUGIN_SURFACE_KIND } from "../plugin-workspace/surface/pluginSurfaceConstants";
import { PluginSurfaceHost } from "../plugin-workspace/surface/PluginSurfaceHost";
import { extOfPath } from "../open-with/openChoices";
import { createPluginEditorBridgeHandler } from "./pluginEditorBridge";
import { findCandidate } from "./pluginEditorCatalog";
import { ensurePluginEditorCandidates, usePluginEditorCandidates } from "./pluginEditorStore";

type SessionState =
  | { phase: "opening" }
  | { phase: "ready"; session: PluginEditorSession }
  | { phase: "failed"; code: string | null; message: string };

function failure(error: unknown): SessionState {
  const code = CommandError.is(error) ? error.code : null;
  const message = error instanceof Error ? error.message : String(error);
  return { phase: "failed", code, message };
}

/** 插件编辑器打不开时的占位：说明原因，并提供「用内置编辑器打开」。 */
export function PluginEditorFailed({ path, reason }: { path: string; reason: string }) {
  const { t } = useTranslation("common");
  const openBuiltin = useEditorStore((s) => s.openWithBuiltinEditor);
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
      data-plugin-editor-failed={path}
    >
      <AlertTriangle size={20} className="text-warning" />
      <p className="text-body text-fg">{t("pluginEditor.body.failed")}</p>
      <p className="break-all text-caption text-fg-muted">{reason}</p>
      <button
        type="button"
        onClick={() => void openBuiltin(path)}
        className="rounded-lg bg-brand px-3 py-1.5 text-body font-medium text-on-accent transition-colors hover:bg-brand-hover"
      >
        {t("pluginEditor.body.openBuiltin")}
      </button>
    </div>
  );
}

/**
 * 编辑器标签里的插件主体（方案 §3.4 E2）：一个文件标签一个实例。
 * 会话随组件挂载开、卸载关（关会话时宿主删掉文档 blob）；换插件 / 换文件即换实例。
 * 由保活层（`PluginEditorKeepAliveLayer`）创建与销毁：切走标签只隐藏、不卸载，
 * 关标签 / 停用插件 / 换编辑器 / 超上限回收时才卸载。
 */
export function PluginEditorBody({ tab }: { tab: FileEditorTab }) {
  const binding = tab.pluginEditor;
  const pluginId = binding?.pluginId ?? "";
  const editorId = binding?.editorId ?? "";
  const { t, i18n } = useTranslation("common");
  ensurePluginEditorCandidates();
  const candidates = usePluginEditorCandidates((s) => s.candidates);
  const loaded = usePluginEditorCandidates((s) => s.loaded);
  const found = findCandidate(candidates, pluginId, editorId);
  // 插件不可用但标签有未保存修改时保活层不销毁实例：沿用最后一次的候选，页面别被换掉。
  const lastCandidate = useRef(found);
  if (found) lastCandidate.current = found;
  const keepDirty = !found && tab.dirty;
  const candidate = found ?? (keepDirty ? lastCandidate.current : undefined);
  const bindInstance = useEditorStore((s) => s.bindPluginEditorInstance);
  const [state, setState] = useState<SessionState>({ phase: "opening" });
  const isDark = useThemeStore(selectIsDark);
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const languageRef = useRef(i18n.language);
  languageRef.current = i18n.language;
  const surfaceRef = useRef<PluginSurfaceHandle>(null);
  // 磁盘被外部改写时递增：重开会话，插件重新 read_document。
  const reloadNonce = usePluginEditorReloadStore((s) => s.nonceByPath[tab.path] ?? 0);

  useEffect(() => {
    if (!pluginId || !editorId) return;
    let alive = true;
    let opened: PluginEditorSession | null = null;
    setState({ phase: "opening" });
    // 新会话从磁盘重读：上一个实例留下的未保存标记已无对应修改，清零。保活后只在真正重建
    // （实例新建、磁盘重载、换绑定）时走到这里，切标签不再重开会话、不清标记。
    markFileTabDirty(tab.path, false);
    void recordPluginDocumentStamp(tab.path);
    void invokeCmd(CMD.PLUGIN_EDITOR_OPEN, {
      request: { plugin_id: pluginId, editor_id: editorId, path: tab.path },
    })
      .then((session) => {
        opened = session;
        if (!alive) {
          void closePluginWorkspace(session.instance_id);
          return;
        }
        setState({ phase: "ready", session });
        bindInstance(tab.path, session.instance_id);
      })
      .catch((error: unknown) => {
        if (alive) setState(failure(error));
      });
    return () => {
      alive = false;
      if (opened) void closePluginWorkspace(opened.instance_id);
      bindInstance(tab.path, null);
      forgetPluginDocumentStamp(tab.path);
    };
  }, [bindInstance, editorId, pluginId, tab.path, reloadNonce]);

  const session = state.phase === "ready" ? state.session : null;
  // 宿主「保存」转交给插件：推送 editor.save_requested，由插件调 saveDocument 写回。
  const instanceId = session?.instance_id ?? null;
  useEffect(() => {
    if (!instanceId) return;
    return registerPluginEditorSaveRequester(instanceId, () =>
      surfaceRef.current?.postEvent(PLUGIN_WORKSPACE_EVENT.EDITOR_SAVE_REQUESTED, {}),
    );
  }, [instanceId]);
  const handler = useMemo(
    () =>
      session && candidate
        ? createPluginEditorBridgeHandler({
            session,
            candidate,
            path: tab.path,
            isDark: () => isDarkRef.current,
            language: () => languageRef.current,
          })
        : null,
    [candidate, session, tab.path],
  );
  const initialContext = useMemo(
    () =>
      session
        ? {
            editor_id: session.editor_id,
            display_name: session.display_name,
            extension: extOfPath(tab.path),
            mode: session.mode,
          }
        : undefined,
    [session, tab.path],
  );

  if (state.phase === "failed") {
    const reason = state.code
      ? t(`pluginEditor.error.${state.code}`, { defaultValue: state.message })
      : state.message;
    return <PluginEditorFailed path={tab.path} reason={reason} />;
  }
  // 插件已停用 / 卸载：候选里没有它，不再给它新会话的入口（有未保存修改的已开实例除外）。
  if (loaded && !candidate) {
    return <PluginEditorFailed path={tab.path} reason={t("pluginEditor.body.unavailable")} />;
  }
  if (!session || !handler) {
    return (
      <div className="flex h-full items-center justify-center text-fg-muted">
        <Loader2 size={18} className="animate-spin" />
      </div>
    );
  }
  return (
    <PluginSurfaceHost
      key={session.instance_id}
      pluginId={session.plugin_id}
      workspaceId={session.workspace_id}
      instanceId={session.instance_id}
      surfaceKind={PLUGIN_SURFACE_KIND.EDITOR}
      nonce={session.nonce}
      url={session.url}
      bridgeVersion={session.bridge_version || PLUGIN_WORKSPACE_PROTOCOL_VERSION}
      title={session.title || tab.name}
      handler={handler}
      initialContext={initialContext}
      showLoadingIndicator
      ref={surfaceRef}
    />
  );
}
