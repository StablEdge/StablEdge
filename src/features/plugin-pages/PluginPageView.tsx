import { Loader2, X } from "../../shared/ui/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginWorkspaceSession } from "../../generated/commands";
import { PLUGIN_WORKSPACE_ERROR } from "../../generated/pluginWorkspaceProtocol";
import { CommandError } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { closePluginWorkspace, openPluginWorkspace } from "../../platform/pluginWorkspace";
import { WorkspaceHeader } from "../../shared/ui/WorkspaceHeader";
import { WORKSPACE_HEADER_ICON_BUTTON_CLASS } from "../../shared/ui/workspacePaneStyles";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { loadPluginMessages } from "../plugin-workspace/pluginWorkspaceLabels";
import { PLUGIN_SURFACE_KIND, PluginSurfaceHost } from "../plugin-workspace/surface";
import { PLUGIN_PAGES_LOG_TAG } from "./constants";
import { createPluginPageBridgeHandler } from "./pluginPageBridgeHandler";
import type { PluginPageEntry } from "./pluginSurfaceCatalog";
import { pluginPageTitle } from "./pluginSurfaceLabels";

const SESSION_EXPIRED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_SESSION_EXPIRED;

export interface PluginPageViewProps {
  entry: PluginPageEntry;
  /** 插件请求 `ui.close` 或用户点关闭：交给上层回到默认页。 */
  onClose: () => void;
}

/**
 * 插件整页：会话随组件挂载开、卸载关；iframe 与 bridge 校验复用 {@link PluginSurfaceHost}
 * （surfaceKind = page，崩溃时显示占位、不自动重载）。会话过期时重开一次新 instance。
 */
export function PluginPageView({ entry, onClose }: PluginPageViewProps) {
  const { t, i18n } = useTranslation("workspace");
  const [session, setSession] = useState<PluginWorkspaceSession | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const isDark = useThemeStore(selectIsDark);
  const latest = useRef({ isDark, t, language: i18n.language, onClose });
  latest.current = { isDark, t, language: i18n.language, onClose };
  const { pluginId } = entry;
  const workspaceId = entry.workspace.workspace.id;
  const placement = entry.workspace.workspace.default_placement;

  useEffect(() => {
    let alive = true;
    let opened: PluginWorkspaceSession | null = null;
    setSession(null);
    setFailed(false);
    void openPluginWorkspace({ plugin_id: pluginId, workspace_id: workspaceId, placement })
      .then((next) => {
        opened = next;
        if (alive) setSession(next);
        else void closePluginWorkspace(next.instance_id);
      })
      .catch((error: unknown) => {
        logger.warn(`${PLUGIN_PAGES_LOG_TAG} open page session failed`, { error: String(error) });
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
      if (opened) void closePluginWorkspace(opened.instance_id);
    };
  }, [pluginId, workspaceId, placement, attempt]);

  const handler = useMemo(
    () =>
      session
        ? createPluginPageBridgeHandler({
            entry,
            session,
            pendingWorkerRequests: new Set<string>(),
            language: () => latest.current.language,
            isDark: () => latest.current.isDark,
            filesLabels: () => ({
              exportTitle: latest.current.t("pluginWorkspace.files.exportTitle"),
              openTitle: latest.current.t("pluginWorkspace.files.openTitle"),
              allowedFilesFilter: latest.current.t("pluginWorkspace.files.allowedFiles"),
            }),
            onTitle: setTitleOverride,
            onClose: () => latest.current.onClose(),
          })
        : null,
    [entry, session],
  );

  const loadLocaleBundle = useCallback(
    (language: string) => loadPluginMessages(entry.workspace, language),
    [entry.workspace],
  );

  const onRequestError = useCallback((error: unknown) => {
    if (CommandError.is(error) && error.code === SESSION_EXPIRED) setAttempt((n) => n + 1);
  }, []);

  const title = titleOverride ?? pluginPageTitle(entry, i18n.language);

  return (
    <section
      data-plugin-page={entry.key}
      className="relative flex h-full w-full min-w-0 flex-1 flex-col overflow-hidden"
    >
      <WorkspaceHeader
        rightActions={
          <button
            type="button"
            onClick={onClose}
            className={WORKSPACE_HEADER_ICON_BUTTON_CLASS}
            title={t("pluginPage.close")}
            aria-label={t("pluginPage.close")}
          >
            <X size={14} />
          </button>
        }
        contentClassName="flex min-w-0 items-center gap-1.5 px-1"
      >
        <span className="min-w-0 truncate text-body font-medium text-fg" title={title}>
          {title}
        </span>
      </WorkspaceHeader>
      {session && handler ? (
        <PluginSurfaceHost
          key={session.instance_id}
          pluginId={session.plugin_id}
          workspaceId={session.workspace_id}
          instanceId={session.instance_id}
          surfaceKind={PLUGIN_SURFACE_KIND.PAGE}
          nonce={session.nonce}
          url={session.url}
          bridgeVersion={entry.workspace.workspace.bridge_version}
          title={title}
          handler={handler}
          loadLocaleBundle={loadLocaleBundle}
          onRequestError={onRequestError}
          showLoadingIndicator
          className="relative min-h-0 flex-1 bg-surface"
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-fg-muted">
          {failed ? (
            <>
              <p className="text-body text-fg">{t("pluginPage.openFailed")}</p>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="rounded-md px-2 py-1 text-caption text-fg-secondary hover:bg-surface-hover"
              >
                {t("pluginPage.retry")}
              </button>
            </>
          ) : (
            <Loader2 size={18} className="animate-spin" aria-label={t("pluginPage.loading")} />
          )}
        </div>
      )}
    </section>
  );
}
