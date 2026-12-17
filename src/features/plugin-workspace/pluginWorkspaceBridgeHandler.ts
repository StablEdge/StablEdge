import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { publishPluginWorkspaceContext } from "../../platform/pluginWorkspace";
import { readPluginHostIdentity } from "../../platform/pluginIdentity";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { handleAgentBridgeMethod, isAgentLiteMethod, workspaceAgentSurface } from "./agentLite";
import { MAX_PLUGIN_SURFACE_TITLE_CHARS } from "./bridgeConstants";
import { bridgeError, requiredObject, requiredPlacement, requiredString } from "./bridgeMessaging";
import { handlePluginDataBridge, type PendingPluginCapture } from "./pluginDataBridge";
import { invokePluginHostServiceFromBridge } from "./pluginHostServiceBridge";
import { handleWorkerBridgeMethod } from "./pluginWorkerBridge";
import { loadPluginMessages } from "./pluginWorkspaceLabels";
import { usePluginWorkspaceStore, type PluginWorkspaceEntry } from "./pluginWorkspaceStore";
import { pluginSurfaceTheme } from "./surface/pluginSurfaceConstants";
import type { PluginSurfaceRequestHandler } from "./surface/pluginSurfaceTypes";

/** 插件 `events.emit` 转发到宿主窗口的 DOM 事件名。 */
export const PLUGIN_WORKSPACE_DOM_EVENT = "stabledge:plugin-workspace-event";

const CAPABILITY = {
  AGENT_EVENTS: "agent.events",
  AGENT_CONTEXT: "agent.context",
} as const;

export interface PluginFilesDialogLabels {
  exportTitle: string;
  openTitle: string;
  allowedFilesFilter: string;
}

export interface PluginWorkspaceBridgeDeps {
  /** 本 surface 的 Worker 调用中、尚无审计的 request_id。 */
  pendingWorkerRequests: Set<string>;
  pendingCaptures: Map<string, PendingPluginCapture>;
  language: () => string;
  filesLabels: () => PluginFilesDialogLabels;
}

/**
 * 按 instanceId 找回它所在的侧栏块。
 *
 * 侧栏 store 仍以 leafId 为键（布局树位置、Agent 绑定都挂在 leafId 上），但 bridge
 * 只认 instance：同一个 leaf 重连后会换新 instance，旧 instance 的迟到请求在这里
 * 找不到归属，直接拒绝，绝不会改到新会话上。
 */
export function findPluginWorkspaceLeaf(
  instanceId: string,
): { leafId: WorkspaceLeafId; entry: PluginWorkspaceEntry } | null {
  const { sessions } = usePluginWorkspaceStore.getState();
  for (const [leafId, entry] of Object.entries(sessions)) {
    if (entry.session.instance_id === instanceId) {
      return { leafId: leafId as WorkspaceLeafId, entry };
    }
  }
  return null;
}

function requireCapability(entry: PluginWorkspaceEntry, capability: string): void {
  if (!entry.definition.capabilities.includes(capability)) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
      `${capability} capability is not granted`,
    );
  }
}

/** 侧栏面板（surfaceKind = workspace）的 bridge 方法处理器。 */
export function createPluginWorkspaceBridgeHandler(
  deps: PluginWorkspaceBridgeDeps,
): PluginSurfaceRequestHandler {
  return async ({ envelope, context }) => {
    // 只有示例卡查看浮层能执行卡片动作。
    if (envelope.method === PLUGIN_WORKSPACE_METHOD.STARTER_VIEW_APPLY) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
        "starter_view.apply is unavailable in a workspace panel",
      );
    }
    const owner = findPluginWorkspaceLeaf(context.instanceId);
    if (!owner) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
        "plugin surface is no longer active",
      );
    }
    const { leafId, entry } = owner;
    const { session: active, definition } = entry;
    const store = usePluginWorkspaceStore.getState();

    // `agent.lite.*`（Q459）；`agent.trigger` 照旧从下面的数据桥进，最后走到同一个入口。
    if (isAgentLiteMethod(envelope.method)) {
      const agent = await handleAgentBridgeMethod(
        envelope.method,
        envelope.params,
        workspaceAgentSurface(leafId, entry),
      );
      return agent.result;
    }

    const dataBridge = await handlePluginDataBridge(
      envelope,
      leafId,
      active,
      definition,
      deps.pendingCaptures,
      deps.filesLabels(),
    );
    if (dataBridge.handled) return dataBridge.result;

    const worker = await handleWorkerBridgeMethod(envelope, {
      instanceId: active.instance_id,
      workspaceId: active.workspace_id,
      definition,
      pendingRequests: deps.pendingWorkerRequests,
      snapshotVersion: () =>
        findPluginWorkspaceLeaf(context.instanceId)?.entry.snapshotVersion ?? null,
    });
    if (worker.handled) return worker.result;

    switch (envelope.method) {
      case PLUGIN_WORKSPACE_METHOD.BRIDGE_READY:
        return {
          plugin_id: active.plugin_id,
          workspace_id: active.workspace_id,
          instance_id: active.instance_id,
          placement: active.placement,
          granted_permissions: definition.capabilities,
          theme: pluginSurfaceTheme(document.documentElement.classList.contains("dark")),
          user: await readPluginHostIdentity(),
          ...(await loadPluginMessages(definition, deps.language())),
        };
      case PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE:
        return invokePluginHostServiceFromBridge(
          active.plugin_id,
          envelope.params,
          active.instance_id,
        );
      case PLUGIN_WORKSPACE_METHOD.UI_SET_TITLE:
        store.setTitle(
          leafId,
          requiredString(envelope.params.title, "title").slice(0, MAX_PLUGIN_SURFACE_TITLE_CHARS),
        );
        return null;
      case PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY:
        store.setDirty(leafId, envelope.params.dirty === true);
        return null;
      case PLUGIN_WORKSPACE_METHOD.UI_REQUEST_PLACEMENT:
        store.requestPlacement(leafId, requiredPlacement(envelope.params.placement));
        return null;
      case PLUGIN_WORKSPACE_METHOD.UI_CLOSE:
        await store.close(leafId);
        return null;
      case PLUGIN_WORKSPACE_METHOD.EVENTS_EMIT:
        requireCapability(entry, CAPABILITY.AGENT_EVENTS);
        window.dispatchEvent(
          new CustomEvent(PLUGIN_WORKSPACE_DOM_EVENT, {
            detail: {
              pluginId: active.plugin_id,
              workspaceId: active.workspace_id,
              name: requiredString(envelope.params.name, "name"),
              payload: envelope.params.payload,
            },
          }),
        );
        return null;
      case PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH: {
        requireCapability(entry, CAPABILITY.AGENT_CONTEXT);
        const snapshot = await publishPluginWorkspaceContext(
          active.instance_id,
          requiredObject(envelope.params.snapshot, "snapshot"),
        );
        store.setSnapshotVersion(leafId, snapshot.version);
        return { version: snapshot.version };
      }
      default:
        throw bridgeError(
          PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
          "Unsupported bridge method",
        );
    }
  };
}
