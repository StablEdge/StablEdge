/**
 * 示例卡查看浮层（surfaceKind = starter_view）的 bridge 处理器：白名单，默认拒绝。
 *
 * 名单见 {@link STARTER_VIEW_ALLOWED_METHODS}（与 Rust 同名常量一致）：`bridge.ready`、本插件 Worker 的
 * `worker.invoke` / `status` / `cancel`、`storage.get`、`ui.close`（关浮层）、`starter_view.apply`。
 * 主题与语言由 PluginSurfaceHost 推事件，
 * `ui.report_crash` 由宿主派发层统一处理，都不进这里。其余方法（含写存储、开窗、开页、
 * `agent.*`、改输入框）一律 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。
 *
 * `window.*` / `profile.*` / `surface.*` / `account.*` / `chat.*` 不经 handler、先交 router：
 * 浮层用 {@link starterViewMethodRouter} 一律拒绝（含 `surface.post_message`）。
 */
import type { PluginStarterViewSession } from "../../../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../../generated/pluginWorkspaceProtocol";
import { getPluginWorkspaceValue } from "../../../../platform/pluginWorkspace";
import { bridgeError, requiredString } from "../../../plugin-workspace/bridgeMessaging";
import { handleWorkerBridgeMethod } from "../../../plugin-workspace/pluginWorkerBridge";
import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";
import { loadPluginMessages } from "../../../plugin-workspace/pluginWorkspaceLabels";
import { USER_ACTIVATED_PARAM } from "../../../plugin-workspace/surface/bridgeUserActivation";
import { pluginSurfaceTheme } from "../../../plugin-workspace/surface/pluginSurfaceConstants";
import type {
  PluginSurfaceMethodRouter,
  PluginSurfaceRequestHandler,
} from "../../../plugin-workspace/surface/pluginSurfaceTypes";
import type { PluginCardClickAction } from "../pluginCardChip";
import { STARTER_VIEW_ALLOWED_METHODS } from "./starterViewConstants";

const PERMISSION_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;
const METHOD = PLUGIN_WORKSPACE_METHOD;

const ALLOWED: ReadonlySet<string> = new Set(STARTER_VIEW_ALLOWED_METHODS);
const WORKER_METHODS: ReadonlySet<string> = new Set<string>([
  METHOD.WORKER_INVOKE,
  METHOD.WORKER_STATUS,
  METHOD.WORKER_CANCEL,
]);

/** `starter_view.apply` 的结果：实际执行的卡片动作。 */
export interface StarterViewApplyResult {
  action: PluginCardClickAction;
}

export interface StarterViewBridgeDeps {
  session: PluginStarterViewSession;
  /** 本插件这个 workspace 的定义；拿不到（未授予界面、已停用）时 Worker 方法一律拒绝。 */
  definition: () => Promise<AvailablePluginWorkspace | null>;
  language: () => string;
  isDark: () => boolean;
  /** 收到 `bridge.ready`：浮层从加载中转为正常。 */
  onReady: () => void;
  /** 页面调 `ui.close`：应答发出后关浮层。 */
  onClose: () => void;
  /** 执行会话绑定的那张卡；卡片、启用状态与「只认一次」都由它核对。 */
  apply: (instanceId: string) => Promise<StarterViewApplyResult>;
}

function denied(method: string): Error {
  return bridgeError(PERMISSION_DENIED, `${method} is unavailable in a starter card view`);
}

export function createStarterViewBridgeHandler(
  deps: StarterViewBridgeDeps,
): PluginSurfaceRequestHandler {
  const { session } = deps;
  const pendingWorkerRequests = new Set<string>();

  const ready = async () => {
    const definition = await deps.definition();
    const messages = await loadPluginMessages(
      { pluginId: session.pluginId, i18n: definition?.i18n ?? null },
      deps.language(),
    );
    deps.onReady();
    return {
      plugin_id: session.pluginId,
      workspace_id: session.workspaceId,
      instance_id: session.instanceId,
      granted_permissions: definition ? [...definition.capabilities] : [],
      theme: pluginSurfaceTheme(deps.isDark()),
      ...messages,
    };
  };

  const worker = async (envelope: Parameters<PluginSurfaceRequestHandler>[0]["envelope"]) => {
    const definition = await deps.definition();
    if (!definition) throw denied(envelope.method);
    const handled = await handleWorkerBridgeMethod(envelope, {
      instanceId: session.instanceId,
      workspaceId: session.workspaceId,
      definition,
      pendingRequests: pendingWorkerRequests,
      snapshotVersion: () => null,
    });
    if (!handled.handled) throw denied(envelope.method);
    return handled.result;
  };

  return async ({ envelope, context }) => {
    const { method, params } = envelope;
    // 先过名单：名单外的一律拒绝，不进任何分支。
    if (!ALLOWED.has(method)) throw denied(method);
    if (method === METHOD.BRIDGE_READY) return ready();
    if (WORKER_METHODS.has(method)) return worker(envelope);
    if (method === METHOD.STORAGE_GET) {
      return getPluginWorkspaceValue(context.instanceId, requiredString(params.key, "key"));
    }
    if (method === METHOD.UI_CLOSE) {
      deps.onClose();
      return null;
    }
    if (method === METHOD.STARTER_VIEW_APPLY) {
      // 入口已按浏览器的激活状态改写过 user_activated，插件自报不算数；其余字段一律不看。
      if (params[USER_ACTIVATED_PARAM] !== true) {
        throw bridgeError(
          PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
          "starter_view.apply requires a user gesture",
        );
      }
      return deps.apply(context.instanceId);
    }
    throw denied(method);
  };
}

/** 统一裁决的方法（`window.*`、`surface.*`、`chat.*` 等）在浮层里一律拒绝。 */
export const starterViewMethodRouter: PluginSurfaceMethodRouter = ({ envelope }) =>
  Promise.reject(denied(envelope.method));
