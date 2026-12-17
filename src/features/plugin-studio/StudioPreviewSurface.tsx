import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginWorkspaceSession, StudioPreviewSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_PROTOCOL_VERSION,
} from "../../generated/pluginWorkspaceProtocol";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { PLUGIN_SURFACE_KIND, PluginSurfaceHost } from "../plugin-workspace/surface";
import type { PluginSurfaceHandle } from "../plugin-workspace/surface/pluginSurfaceTypes";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../settings/ui/settingsStyles";
import {
  createStudioPreviewAgentTrigger,
  type StudioPreviewAgentTrigger,
} from "./studioPreviewAgentTrigger";
import { subscribeStudioPreviewAgentEvents } from "./studioPreviewAgentEvents";
import {
  createStudioPreviewBridgeHandler,
  studioPreviewMethodRouter,
  studioPreviewSurfaceKey,
} from "./studioPreviewBridgeHandler";
import { loadStudioPreviewMessages } from "./studioPreviewMessages";

const PREVIEW_CONTAINER_CLASS = "relative h-80 w-full";
const PREVIEW_FRAME_CLASS = "h-full w-full rounded border-0 bg-surface";
const EXPIRED_NOTICE_CLASS = "space-y-1 rounded-chat-control bg-chat-block p-3";

export interface StudioPreviewSurfaceProps {
  preview: StudioPreviewSession;
  /** 预览界面会话（`preview.workspace_session`）。 */
  session: PluginWorkspaceSession;
  /** 启动前校验报告里全部本电脑模式 Worker。 */
  localModeWorkers: readonly string[];
  /** 会话过期后用户点「重新预览」。 */
  onRestart: () => void;
  /** 预览插件成功触发了一次 Agent。 */
  onAgentTriggered: () => void;
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

/**
 * 工作室的预览界面：iframe 与 bridge 校验复用 {@link PluginSurfaceHost}（`user_activated`
 * 的改写也在它的收消息入口），方法处理与 router 是预览专用的，能力按宿主授予的转发。
 * 登记键用预览专用键，与同 id 的已安装插件隔开。
 *
 * 宿主回 `PLUGIN_WORKSPACE_SESSION_EXPIRED`（闲置过久或连续预览到了最长时长）时，界面换成
 * 过期提示与「重新预览」按钮。
 */
export function StudioPreviewSurface(props: StudioPreviewSurfaceProps) {
  const { preview, session, localModeWorkers } = props;
  const { t, i18n } = useTranslation("kb");
  const isDark = useThemeStore(selectIsDark);
  const [expired, setExpired] = useState(false);
  const surfaceRef = useRef<PluginSurfaceHandle>(null);
  const triggerRef = useRef<StudioPreviewAgentTrigger | null>(null);
  const latest = useRef({ isDark, language: i18n.language, props });
  latest.current = { isDark, language: i18n.language, props };

  const { epoch, plugin_id: pluginId } = preview;
  const instanceId = session.instance_id;
  // 触发器与 Agent 事件订阅跟着这次预览界面走：卸载（停止、换会话）即作废、退订。
  useEffect(() => {
    const trigger = createStudioPreviewAgentTrigger({
      epoch,
      instanceId,
      pluginId,
      onTriggered: () => latest.current.props.onAgentTriggered(),
    });
    triggerRef.current = trigger;
    const unsubscribe = subscribeStudioPreviewAgentEvents(instanceId, (event, payload) =>
      surfaceRef.current?.postEvent(event, payload),
    );
    return () => {
      trigger.dispose();
      if (triggerRef.current === trigger) triggerRef.current = null;
      unsubscribe();
    };
  }, [epoch, instanceId, pluginId]);

  const handler = useMemo(
    () =>
      createStudioPreviewBridgeHandler({
        preview,
        session,
        localModeWorkers,
        language: () => latest.current.language,
        isDark: () => latest.current.isDark,
        agentTrigger: () => triggerRef.current,
      }),
    [preview, session, localModeWorkers],
  );

  const loadLocaleBundle = useMemo(
    () =>
      preview.i18n ? (language: string) => loadStudioPreviewMessages(preview, language) : undefined,
    [preview],
  );

  const onRequestError = (error: unknown) => {
    if (errorCode(error) === PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_SESSION_EXPIRED) {
      setExpired(true);
    }
  };

  if (expired) {
    return (
      <div className={EXPIRED_NOTICE_CLASS} role="alert">
        <div className="font-medium text-fg">{t("plugins.creator.studioPreviewExpiredTitle")}</div>
        <p className="text-fg-muted">{t("plugins.creator.studioPreviewExpiredHint")}</p>
        <button
          type="button"
          onClick={props.onRestart}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t("plugins.creator.studioPreviewRestart")}
        </button>
      </div>
    );
  }

  return (
    <PluginSurfaceHost
      key={instanceId}
      ref={surfaceRef}
      pluginId={studioPreviewSurfaceKey(instanceId)}
      workspaceId={session.workspace_id}
      instanceId={instanceId}
      surfaceKind={PLUGIN_SURFACE_KIND.WORKSPACE}
      nonce={session.nonce}
      url={session.url}
      bridgeVersion={PLUGIN_WORKSPACE_PROTOCOL_VERSION}
      title={t("plugins.creator.studioPreviewTitle")}
      handler={handler}
      methodRouter={studioPreviewMethodRouter}
      loadLocaleBundle={loadLocaleBundle}
      onRequestError={onRequestError}
      className={PREVIEW_CONTAINER_CLASS}
      frameClassName={PREVIEW_FRAME_CLASS}
    />
  );
}
