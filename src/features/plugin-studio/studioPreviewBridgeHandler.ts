import type { PluginWorkspaceSession, StudioPreviewSession } from "../../generated/commands";
import { PLUGIN_WORKSPACE_METHOD } from "../../generated/pluginWorkspaceProtocol";
import { pluginSurfaceTheme } from "../plugin-workspace/surface/pluginSurfaceConstants";
import type {
  PluginSurfaceMethodRouter,
  PluginSurfaceRequestHandler,
} from "../plugin-workspace/surface/pluginSurfaceTypes";
import type { StudioPreviewAgentTrigger } from "./studioPreviewAgentTrigger";
import {
  forwardStudioPreviewMethod,
  studioPreviewGrantedCapabilities,
  unavailableInPreview,
  type StudioPreviewForwardContext,
} from "./studioPreviewForwarding";
import { loadStudioPreviewMessages } from "./studioPreviewMessages";

export { STUDIO_PREVIEW_UNAVAILABLE_MESSAGE } from "./studioPreviewConstants";

/**
 * 插件开发工作室预览界面的 bridge 处理器。
 *
 * - `bridge.ready` 回宿主实际授予预览界面的能力和预览包词表，不下发账号身份。
 * - `ui.*` 外观类调用本地应答（`ui.close` 不停止预览）。
 * - 支持名单里的能力（存储、宿主服务、Worker、上下文、事件、打开网址、触发 Agent）按授权转给
 *   宿主，见 {@link forwardStudioPreviewMethod}；宿主按预览登记逐次判定，拒绝原样回给插件。
 * - 其余方法（`files.*`、`editor.*`、`ui.capture_complete` 等）预览不支持，一律拒绝。
 */

/**
 * 预览 surface 在前端登记表里的键前缀。预览插件可能与已安装的正式插件同 id，
 * 用「前缀 + instance_id」登记，按 pluginId 广播的宿主事件就不会送到预览里。
 */
export const STUDIO_PREVIEW_SURFACE_KEY_PREFIX = "studio-preview:";

export function studioPreviewSurfaceKey(instanceId: string): string {
  return `${STUDIO_PREVIEW_SURFACE_KEY_PREFIX}${instanceId}`;
}

/** 预览里只做本地应答、不产生副作用的 `ui.*` 方法。 */
const LOCAL_NO_OP_METHODS: ReadonlySet<string> = new Set<string>([
  PLUGIN_WORKSPACE_METHOD.UI_SET_TITLE,
  PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY,
  PLUGIN_WORKSPACE_METHOD.UI_REQUEST_PLACEMENT,
  PLUGIN_WORKSPACE_METHOD.UI_CLOSE,
]);

export interface StudioPreviewBridgeDeps {
  preview: StudioPreviewSession;
  /** 预览界面会话（`preview.workspace_session`）。 */
  session: PluginWorkspaceSession;
  /** 启动前校验报告里全部本电脑模式 Worker。 */
  localModeWorkers: readonly string[];
  /** 宿主当前语言。 */
  language: () => string;
  isDark: () => boolean;
  /** 本次预览界面的 Agent 触发器；界面已卸载时为 null。 */
  agentTrigger: () => StudioPreviewAgentTrigger | null;
}

export function createStudioPreviewBridgeHandler(
  deps: StudioPreviewBridgeDeps,
): PluginSurfaceRequestHandler {
  const { preview, session } = deps;
  const context: StudioPreviewForwardContext = {
    preview,
    session,
    granted: studioPreviewGrantedCapabilities(preview),
    localModeWorkers: deps.localModeWorkers,
    pendingWorkerRequests: new Set<string>(),
    snapshot: { version: null },
    agentTrigger: deps.agentTrigger,
  };
  return async ({ envelope }) => {
    if (envelope.method === PLUGIN_WORKSPACE_METHOD.BRIDGE_READY) {
      return {
        plugin_id: session.plugin_id,
        workspace_id: session.workspace_id,
        instance_id: session.instance_id,
        placement: session.placement,
        granted_permissions: [...context.granted],
        theme: pluginSurfaceTheme(deps.isDark()),
        ...(await loadStudioPreviewMessages(preview, deps.language())),
      };
    }
    if (LOCAL_NO_OP_METHODS.has(envelope.method)) return null;
    const forwarded = await forwardStudioPreviewMethod(envelope, context);
    if (forwarded.handled) return forwarded.result;
    throw unavailableInPreview();
  };
}

/** `window.*` / `profile.*` / `surface.*` 不经 handler、先交 router：预览里一律拒绝。 */
export const studioPreviewMethodRouter: PluginSurfaceMethodRouter = () =>
  Promise.reject(unavailableInPreview());
