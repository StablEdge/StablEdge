import type { PluginWorkspaceSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { readPluginHostIdentity } from "../../platform/pluginIdentity";
import {
  closePluginWindow,
  setPluginWindowTitle,
  type PluginWindowBootstrap,
} from "../../platform/pluginWindows";
import { MAX_PLUGIN_SURFACE_TITLE_CHARS } from "../plugin-workspace/bridgeConstants";
import { bridgeError, requiredString } from "../plugin-workspace/bridgeMessaging";
import {
  handlePluginDataBridge,
  type PendingPluginCapture,
} from "../plugin-workspace/pluginDataBridge";
import { invokePluginHostServiceFromBridge } from "../plugin-workspace/pluginHostServiceBridge";
import { handleWorkerBridgeMethod } from "../plugin-workspace/pluginWorkerBridge";
import type { AvailablePluginWorkspace } from "../plugin-workspace/pluginWorkspaceCatalog";
import type { PluginFilesDialogLabels } from "../plugin-workspace/pluginWorkspaceBridgeHandler";
import { loadPluginMessages } from "../plugin-workspace/pluginWorkspaceLabels";
import { pluginSurfaceTheme, type PluginSurfaceRequestHandler } from "../plugin-workspace/surface";
import { PLUGIN_WINDOW_AGENT_CAPABILITY_PREFIX, PLUGIN_WINDOW_LEAF_PLACEHOLDER } from "./constants";
import {
  PLUGIN_WINDOW_RELAYED_AGENT_CAPABILITIES,
  PLUGIN_WINDOW_RELAYED_METHODS,
} from "./relay/relayConstants";
import { relayPluginWindowMethod } from "./relay/relayShellClient";
import { closeWithFade } from "./windowFade";

const PERMISSION_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;
const INVALID_REQUEST = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST;

/**
 * 窗口里仍不接的 Agent 方法（与整页一致，宿主 `surface_denies` 也会拒）。`agent.trigger` 与
 * `agent.lite.*` 不在此列：经中继由主窗口代发（Q459）。
 */
const AGENT_METHODS: ReadonlySet<string> = new Set<string>([
  PLUGIN_WORKSPACE_METHOD.UI_CAPTURE_COMPLETE,
  PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH,
  PLUGIN_WORKSPACE_METHOD.EVENTS_EMIT,
]);

export interface PluginWindowBridgeDeps {
  bootstrap: PluginWindowBootstrap;
  definition: AvailablePluginWorkspace;
  pendingWorkerRequests: Set<string>;
  language: () => string;
  isDark: () => boolean;
  filesLabels: () => PluginFilesDialogLabels;
  /** 宿主拼好「插件名 · 」前缀后的完整标题。 */
  onTitle: (title: string) => void;
  /** 插件 `bridge.ready` 已应答（SDK 随即把宿主主题写到插件文档根）。 */
  onBridgeReady?: () => void;
}

/**
 * 窗口 bootstrap 只回 `{instance_id, nonce, url, expires_at}`；数据 bridge 复用侧栏的
 * 实现，需要完整的工作区会话形状。缺的字段从 bootstrap 与 manifest 补齐，数据 bridge
 * 实际只读 `instance_id`。
 */
export function pluginWindowWorkspaceSession(
  bootstrap: PluginWindowBootstrap,
  definition: AvailablePluginWorkspace,
): PluginWorkspaceSession {
  return {
    plugin_id: bootstrap.plugin_id,
    workspace_id: bootstrap.workspace_id,
    instance_id: bootstrap.session.instance_id,
    nonce: bootstrap.session.nonce,
    placement: definition.workspace.default_placement,
    title: bootstrap.title,
    url: bootstrap.session.url,
    expires_at: bootstrap.session.expires_at,
  };
}

async function readIdentityOrNull() {
  // 与侧栏一致返回 user（壳页白名单已放行 `auth_get_active_identity`）；读取失败时省略 user，不让 ready 失败。
  try {
    return await readPluginHostIdentity();
  } catch {
    return undefined;
  }
}

/**
 * 窗口壳页（surfaceKind = window）的 bridge 处理器：侧栏面板的数据 / Worker 能力；
 * `agent.lite.*` / `agent.trigger` / `account.*` 经中继交主窗口，其余 Agent 方法拒绝。
 * `window.*` 不进这里，统一走 surface router（`windowBridgeMethods.ts`）。
 */
export function createPluginWindowBridgeHandler(
  deps: PluginWindowBridgeDeps,
): PluginSurfaceRequestHandler {
  const { bootstrap, definition } = deps;
  const session = pluginWindowWorkspaceSession(bootstrap, definition);
  const grantedPermissions = definition.capabilities.filter(
    (permission) =>
      !permission.startsWith(PLUGIN_WINDOW_AGENT_CAPABILITY_PREFIX) ||
      PLUGIN_WINDOW_RELAYED_AGENT_CAPABILITIES.has(permission),
  );
  const captures = new Map<string, PendingPluginCapture>();

  return async ({ envelope }) => {
    // 只有示例卡查看浮层能执行卡片动作，也不经中继交主窗口。
    if (envelope.method === PLUGIN_WORKSPACE_METHOD.STARTER_VIEW_APPLY) {
      throw bridgeError(PERMISSION_DENIED, "starter_view.apply is unavailable in a plugin window");
    }
    if (PLUGIN_WINDOW_RELAYED_METHODS.has(envelope.method)) {
      // 信封已经过入口改写：`user_activated` 是浏览器核实后的值。
      return relayPluginWindowMethod(session.instance_id, envelope.method, envelope.params);
    }
    if (AGENT_METHODS.has(envelope.method)) {
      throw bridgeError(PERMISSION_DENIED, "agent methods are unavailable in a plugin window");
    }

    const dataBridge = await handlePluginDataBridge(
      envelope,
      PLUGIN_WINDOW_LEAF_PLACEHOLDER,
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
      case PLUGIN_WORKSPACE_METHOD.BRIDGE_READY: {
        const user = await readIdentityOrNull();
        const messages = await loadPluginMessages(definition, deps.language());
        deps.onBridgeReady?.();
        return {
          plugin_id: session.plugin_id,
          workspace_id: session.workspace_id,
          instance_id: session.instance_id,
          placement: session.placement,
          granted_permissions: grantedPermissions,
          theme: pluginSurfaceTheme(deps.isDark()),
          ...(user ? { user } : {}),
          ...messages,
        };
      }
      case PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE:
        return invokePluginHostServiceFromBridge(
          session.plugin_id,
          envelope.params,
          session.instance_id,
        );
      case PLUGIN_WORKSPACE_METHOD.UI_SET_TITLE: {
        const tail = requiredString(envelope.params.title, "title").slice(
          0,
          MAX_PLUGIN_SURFACE_TITLE_CHARS,
        );
        deps.onTitle(await setPluginWindowTitle(tail));
        return null;
      }
      case PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY:
        return null;
      case PLUGIN_WORKSPACE_METHOD.UI_CLOSE:
        await closeWithFade(() => closePluginWindow({}));
        return null;
      default:
        throw bridgeError(INVALID_REQUEST, "method is unavailable in a plugin window");
    }
  };
}
