import { X } from "../../shared/ui/icons";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
} from "../../generated/pluginWorkspaceProtocol";
import { CommandError } from "../../platform/invoke";
import { ingestPluginWorkspaceDrop } from "../../platform/pluginWorkspace";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { WorkspaceHeader } from "../../shared/ui/WorkspaceHeader";
import {
  WORKSPACE_HEADER_ICON_BUTTON_CLASS,
  WORKSPACE_PANE_FRAME_CLASS,
} from "../../shared/ui/workspacePaneStyles";
import type { PendingPluginCapture } from "./pluginDataBridge";
import { createPluginWorkspaceBridgeHandler } from "./pluginWorkspaceBridgeHandler";
import { loadPluginMessages, workspaceTitle } from "./pluginWorkspaceLabels";
import { usePluginWorkspaceStore } from "./pluginWorkspaceStore";
import { PLUGIN_SURFACE_KIND } from "./surface/pluginSurfaceConstants";
import { PluginSurfaceHost } from "./surface/PluginSurfaceHost";
import type { PluginSurfaceHandle } from "./surface/pluginSurfaceTypes";
import { usePluginWorkspaceAgentEvents } from "./usePluginWorkspaceAgentEvents";
import { usePluginWorkspaceDrop } from "./usePluginWorkspaceDrop";

/** 拖入失败提示停留时长。 */
const DROP_FAILED_NOTICE_MS = 4_000;
const SESSION_EXPIRED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_SESSION_EXPIRED;

function isSessionExpired(error: unknown): boolean {
  return CommandError.is(error) && error.code === SESSION_EXPIRED;
}

/**
 * 侧栏里的一块插件工作区：标题栏、拖放、Agent 事件转发 + 通用宿主 {@link PluginSurfaceHost}。
 *
 * `leafId` 只表示它在布局树上的位置；bridge 身份是会话的 `instance_id`——同一 leaf 重连后
 * 换新 instance，旧 instance 的报文与迟到应答一律作废。
 */
export function PluginWorkspacePane({ leafId }: { leafId: WorkspaceLeafId }) {
  const { t, i18n } = useTranslation("workspace");
  const surfaceRef = useRef<PluginSurfaceHandle>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [dropFailed, setDropFailed] = useState(false);
  const entry = usePluginWorkspaceStore((state) => state.sessions[leafId]);
  const active = entry?.session ?? null;
  const definition = entry?.definition ?? null;
  const close = usePluginWorkspaceStore((state) => state.close);
  const focus = usePluginWorkspaceStore((state) => state.focus);
  const markUnavailable = usePluginWorkspaceStore((state) => state.markUnavailable);
  const instanceId = active?.instance_id ?? null;

  // 按 instance 分配：Worker 待审计表与抓图请求不跨会话复用。
  const perInstance = useMemo(
    () => ({
      pendingWorkerRequests: new Set<string>(),
      pendingCaptures: new Map<string, PendingPluginCapture>(),
      instanceId,
    }),
    [instanceId],
  );
  const tRef = useRef(t);
  tRef.current = t;
  const languageRef = useRef(i18n.language);
  languageRef.current = i18n.language;

  const handler = useMemo(
    () =>
      createPluginWorkspaceBridgeHandler({
        pendingWorkerRequests: perInstance.pendingWorkerRequests,
        pendingCaptures: perInstance.pendingCaptures,
        language: () => languageRef.current,
        filesLabels: () => ({
          exportTitle: tRef.current("pluginWorkspace.files.exportTitle"),
          openTitle: tRef.current("pluginWorkspace.files.openTitle"),
          allowedFilesFilter: tRef.current("pluginWorkspace.files.allowedFiles"),
        }),
      }),
    [perInstance],
  );

  const onRequestError = useCallback(
    (error: unknown) => {
      if (isSessionExpired(error)) markUnavailable(leafId, "session_expired", error);
    },
    [leafId, markUnavailable],
  );

  const loadLocaleBundle = useCallback(
    (language: string) =>
      definition
        ? loadPluginMessages(definition, language)
        : Promise.resolve({ locale: language, messages: {} }),
    [definition],
  );

  const handleDroppedPaths = useCallback(
    (paths: string[]) => {
      if (!instanceId) return;
      void ingestPluginWorkspaceDrop(instanceId, paths)
        .then((files) => {
          setDropFailed(false);
          surfaceRef.current?.postEvent(PLUGIN_WORKSPACE_EVENT.HOST_FILES_DROPPED, { files });
        })
        .catch((error: unknown) => {
          console.warn("[plugin-workspace] drop ingest rejected", error);
          if (isSessionExpired(error)) {
            markUnavailable(leafId, "session_expired", error);
            return;
          }
          setDropFailed(true);
          window.setTimeout(() => setDropFailed(false), DROP_FAILED_NOTICE_MS);
        });
    },
    [instanceId, leafId, markUnavailable],
  );
  const drops = definition?.workspace.drops ?? null;
  const { dragging, over } = usePluginWorkspaceDrop(panelRef, drops, handleDroppedPaths);

  usePluginWorkspaceAgentEvents(active, surfaceRef, perInstance.pendingCaptures);

  if (!entry || !active || !definition) return null;
  const title = workspaceTitle(definition, i18n.language, entry.titleOverride);

  return (
    <section
      ref={panelRef}
      data-workspace-pane-kind="plugin"
      onPointerDownCapture={() => focus(leafId)}
      className={`relative flex h-full w-full min-w-0 flex-1 flex-col overflow-hidden ${WORKSPACE_PANE_FRAME_CLASS}`}
    >
      <WorkspaceHeader
        rightActions={
          <button
            type="button"
            onClick={() => void close(leafId)}
            className={WORKSPACE_HEADER_ICON_BUTTON_CLASS}
            title={t("pluginWorkspace.close")}
            aria-label={t("pluginWorkspace.close")}
          >
            <X size={14} />
          </button>
        }
        contentClassName="flex min-w-0 items-center gap-1.5 px-1"
      >
        <span className="min-w-0 truncate text-body font-medium text-fg" title={title}>
          {title}
          {entry.dirty ? " •" : ""}
        </span>
      </WorkspaceHeader>
      <PluginSurfaceHost
        ref={surfaceRef}
        key={active.instance_id}
        pluginId={active.plugin_id}
        workspaceId={active.workspace_id}
        instanceId={active.instance_id}
        surfaceKind={PLUGIN_SURFACE_KIND.WORKSPACE}
        nonce={active.nonce}
        url={active.url}
        bridgeVersion={definition.workspace.bridge_version}
        title={title}
        handler={handler}
        loadLocaleBundle={loadLocaleBundle}
        onRequestError={onRequestError}
        showLoadingIndicator
        className="relative min-h-0 flex-1 bg-surface"
      >
        {/* 应用内拖拽期间盖住 iframe，让指针事件到得了宿主文档；悬停时兼作高亮层。 */}
        {(dragging || over) && (
          <div
            className={`absolute inset-0 z-10 flex items-center justify-center ${
              over ? "border-2 border-fg/40 bg-fg/5" : ""
            }`}
          >
            {over && (
              <span className="rounded border border-border bg-surface px-3 py-1.5 text-body text-fg shadow-sm">
                {t("pluginWorkspace.dropHere")}
              </span>
            )}
          </div>
        )}
        {dropFailed && (
          <div className="absolute inset-x-0 top-0 z-10 flex justify-center p-2">
            <span className="rounded border border-border bg-surface px-3 py-1.5 text-caption text-fg-muted shadow-sm">
              {t("pluginWorkspace.dropFailed")}
            </span>
          </div>
        )}
      </PluginSurfaceHost>
    </section>
  );
}
