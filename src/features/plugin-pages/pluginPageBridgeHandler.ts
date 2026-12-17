import type { PluginWorkspaceSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { readPluginHostIdentity } from "../../platform/pluginIdentity";
import { handleAgentBridgeMethod, isAgentBridgeMethod } from "../plugin-workspace/agentLite";
import { MAX_PLUGIN_SURFACE_TITLE_CHARS } from "../plugin-workspace/bridgeConstants";
import { bridgeError, requiredString } from "../plugin-workspace/bridgeMessaging";
import {
  handlePluginDataBridge,
  type PendingPluginCapture,
} from "../plugin-workspace/pluginDataBridge";
import type { PluginFilesDialogLabels } from "../plugin-workspace/pluginWorkspaceBridgeHandler";
import { invokePluginHostServiceFromBridge } from "../plugin-workspace/pluginHostServiceBridge";
import { handleWorkerBridgeMethod } from "../plugin-workspace/pluginWorkerBridge";
import { loadPluginMessages } from "../plugin-workspace/pluginWorkspaceLabels";
import { pluginSurfaceTheme, type PluginSurfaceRequestHandler } from "../plugin-workspace/surface";
import { pluginPageAgentSurface, pluginPageGrantedPermissions } from "./pluginPageAgent";
import type { PluginPageEntry } from "./pluginSurfaceCatalog";

const PERMISSION_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;
const INVALID_REQUEST = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST;

/**
 * 整页只放开 `agent.lite.*` 与 `agent.trigger`（Q459 接口契约 §1、§10 第 10 条）；发布上下文、
 * 插件事件、截图这几个方法在整页里照旧拒绝。
 */
const UNAVAILABLE_AGENT_METHODS: ReadonlySet<string> = new Set<string>([
  PLUGIN_WORKSPACE_METHOD.UI_CAPTURE_COMPLETE,
  PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH,
  PLUGIN_WORKSPACE_METHOD.EVENTS_EMIT,
]);

/**
 * 整页里 `handlePluginDataBridge` 需要的布局位置标识。它只给侧栏面板的 `agent.trigger` 用，
 * 而整页的 Agent 方法在进数据桥之前已经处理或拒绝，所以这里放一个不会出现在布局树里的占位值。
 */
const PAGE_LEAF_PLACEHOLDER = "plugin-page";

export interface PluginPageBridgeDeps {
  entry: PluginPageEntry;
  session: PluginWorkspaceSession;
  pendingWorkerRequests: Set<string>;
  language: () => string;
  isDark: () => boolean;
  filesLabels: () => PluginFilesDialogLabels;
  onTitle: (title: string) => void;
  onClose: () => void;
}

/**
 * 整页（surfaceKind = page）的 bridge 方法处理器：侧栏面板的数据 / Worker 能力，加上发起 Agent
 * （`agent.lite.*`、`agent.trigger`）；其余 Agent 能力不接。
 */
export function createPluginPageBridgeHandler(
  deps: PluginPageBridgeDeps,
): PluginSurfaceRequestHandler {
  const { entry, session } = deps;
  const definition = entry.workspace;
  const grantedPermissions = pluginPageGrantedPermissions(definition.capabilities);
  const captures = new Map<string, PendingPluginCapture>();

  return async ({ envelope }) => {
    // 只有示例卡查看浮层能执行卡片动作。
    if (envelope.method === PLUGIN_WORKSPACE_METHOD.STARTER_VIEW_APPLY) {
      throw bridgeError(PERMISSION_DENIED, "starter_view.apply is unavailable in a plugin page");
    }
    if (UNAVAILABLE_AGENT_METHODS.has(envelope.method)) {
      throw bridgeError(PERMISSION_DENIED, "agent methods are unavailable in a plugin page");
    }
    if (isAgentBridgeMethod(envelope.method)) {
      const agent = await handleAgentBridgeMethod(
        envelope.method,
        envelope.params,
        pluginPageAgentSurface(session, definition),
      );
      return agent.result;
    }

    const dataBridge = await handlePluginDataBridge(
      envelope,
      PAGE_LEAF_PLACEHOLDER,
      session,
      definition,
      captures,
      deps.filesLabels(),
    );
    if (dataBridge.handled) return dataBridge.result;

    const worker = await handleWorkerBridgeMethod(envelope, {
      instanceId: session.instance_id,
      workspaceId: session.workspace_id,
      definition,
      pendingRequests: deps.pendingWorkerRequests,
      snapshotVersion: () => null,
    });
    if (worker.handled) return worker.result;

    switch (envelope.method) {
      case PLUGIN_WORKSPACE_METHOD.BRIDGE_READY:
        return {
          plugin_id: session.plugin_id,
          workspace_id: session.workspace_id,
          instance_id: session.instance_id,
          placement: session.placement,
          granted_permissions: grantedPermissions,
          theme: pluginSurfaceTheme(deps.isDark()),
          user: await readPluginHostIdentity(),
          ...(await loadPluginMessages(definition, deps.language())),
        };
      case PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE:
        return invokePluginHostServiceFromBridge(
          session.plugin_id,
          envelope.params,
          session.instance_id,
        );
      case PLUGIN_WORKSPACE_METHOD.UI_SET_TITLE:
        deps.onTitle(
          requiredString(envelope.params.title, "title").slice(0, MAX_PLUGIN_SURFACE_TITLE_CHARS),
        );
        return null;
      case PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY:
        return null;
      case PLUGIN_WORKSPACE_METHOD.UI_CLOSE:
        deps.onClose();
        return null;
      default:
        throw bridgeError(INVALID_REQUEST, "method is unavailable in a plugin page");
    }
  };
}
