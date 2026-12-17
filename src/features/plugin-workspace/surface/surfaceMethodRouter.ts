import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { bridgeError } from "../bridgeMessaging";
import type { PluginSurfaceMethodRouter, PluginSurfaceRequestHandler } from "./pluginSurfaceTypes";

/**
 * 由「出现位置」宿主统一裁决的 bridge 方法的命名空间（方案 §5）：`window.*` 与 `profile.*`；
 * W4 的 `surface.*`（同插件 surface 互发消息，由 surfaceMessagingRuntime 注册）同样走 router；
 * Q459 的 `account.*`（只读额度，由 plugin-account 注册并按界面实例的授权放行）也走 router；
 * 0.4.6 的 `chat.*`（`chat.insert_chip` 放进输入框，主窗口按栏落点、独立窗口经宿主中继；
 * `chat.chip_drag` 拖拽会话由 chat/plugin-chip-drag 注册）同样走 router。
 */
export const PLUGIN_SURFACE_ROUTED_METHOD_PREFIXES: readonly string[] = [
  "window.",
  "profile.",
  "surface.",
  "account.",
  "chat.",
];

/**
 * 39-1 预留、由「出现位置」宿主统一裁决的 bridge 方法，从生成的 registry 按命名空间推导，
 * registry 新增 `window.*` / `profile.*` 方法时自动纳入，不手工维护列表。
 *
 * 这些方法与 surface 自己的业务无关（开窗、改窗口布局、写信息条状态），所以不交给
 * 各位置的 handler，而是统一走 router。各分支按方法名注册处理器（C 注册 `window.*`、
 * D 注册 `profile.set_status`）；没有注册的方法一律返回 `PLUGIN_WORKSPACE_INVALID_REQUEST`
 * ——与这些方法上线前的行为一致。
 */
export const PLUGIN_SURFACE_ROUTED_METHODS: ReadonlySet<string> = new Set<string>(
  Object.values(PLUGIN_WORKSPACE_METHOD).filter((method) =>
    PLUGIN_SURFACE_ROUTED_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix)),
  ),
);

export function isPluginSurfaceRoutedMethod(method: string): boolean {
  return PLUGIN_SURFACE_ROUTED_METHODS.has(method);
}

/**
 * 按方法名登记的处理器栈。同一方法可被多次注册（StrictMode 重挂、HMR、测试替身），
 * 栈顶生效；注销只移除自己那一项，不会误删后注册的处理器。
 */
const methodHandlers = new Map<string, PluginSurfaceRequestHandler[]>();

/**
 * 为一个 routed 方法注册处理器，返回注销函数。
 *
 * 只接受 {@link PLUGIN_SURFACE_ROUTED_METHODS} 里的方法：其余方法属于各位置自己的
 * handler，不允许借注册表劫持（如 `bridge.ready`、`storage.*`）。
 */
export function registerPluginSurfaceMethodHandler(
  method: string,
  handler: PluginSurfaceRequestHandler,
): () => void {
  if (!isPluginSurfaceRoutedMethod(method)) {
    throw new Error(`${method} is not a routed plugin surface method`);
  }
  // 每次注册包一层独立引用：同一函数注册两次时，注销也只摘掉其中一次。
  const entry: PluginSurfaceRequestHandler = (request) => handler(request);
  const stack = methodHandlers.get(method) ?? [];
  methodHandlers.set(method, [...stack, entry]);
  return () => {
    const current = methodHandlers.get(method);
    if (!current) return;
    const next = current.filter((candidate) => candidate !== entry);
    if (next.length > 0) methodHandlers.set(method, next);
    else methodHandlers.delete(method);
  };
}

/** 该方法当前是否有已注册的处理器。 */
export function hasPluginSurfaceMethodHandler(method: string): boolean {
  return (methodHandlers.get(method)?.length ?? 0) > 0;
}

/**
 * 默认 router：按方法名查注册表，命中则交给栈顶处理器，否则拒绝。
 * 没有任何注册时行为与 B 分支的「一律拒绝」完全一致。
 */
export const defaultPluginSurfaceMethodRouter: PluginSurfaceMethodRouter = (request) => {
  const stack = methodHandlers.get(request.envelope.method);
  const handler = stack?.[stack.length - 1];
  if (handler) return handler(request);
  return Promise.reject(
    bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
      `${request.envelope.method} is not available on this host`,
    ),
  );
};

let installedRouter: PluginSurfaceMethodRouter = defaultPluginSurfaceMethodRouter;

/**
 * 整体替换全局 router，返回恢复先前 router 的函数（B 分支接口，保留兼容）。
 *
 * 替换后注册表不再生效，仅适合测试或需要完全接管的场景；常规接入请用
 * {@link registerPluginSurfaceMethodHandler}。单个 surface 也可以用 `PluginSurfaceHost`
 * 的 `methodRouter` prop 覆盖。
 */
export function installPluginSurfaceMethodRouter(router: PluginSurfaceMethodRouter): () => void {
  const previous = installedRouter;
  installedRouter = router;
  return () => {
    if (installedRouter === router) installedRouter = previous;
  };
}

export function currentPluginSurfaceMethodRouter(): PluginSurfaceMethodRouter {
  return installedRouter;
}
