/**
 * 插件独立窗口的前端封装（`docs/mode/插件窗口能力方案.md` §6）。
 *
 * 业务代码一律经这里调用 `plugin_window_*` 命令和订阅 `plugin_window_changed`，
 * 不直接 `invokeCmd` / `listen`。类型全部从命令契约推导（`pluginWindowCommands.ts`
 * → `generated/commands.ts`），不手抄。
 */
import { WINDOW_LABEL } from "../generated/ipc_constants";
import { initializeAccountScopeToken } from "./accountScope";
import { CMD, type ContractArgs, type ContractResult } from "./commands";
import { EVENT, type HostEventPayloadMap } from "./events";
import { invokeCmd } from "./invoke";
import { listenHostEvent, type UnlistenFn } from "./listen";
import { currentWindowLabel, hasTauriWindow, isMainWindow } from "./windowIdentity";

export type PluginWindowBootstrap = ContractResult<typeof CMD.PLUGIN_WINDOW_BOOTSTRAP>;
export type PluginWindowCapabilities = PluginWindowBootstrap["capabilities"];
export type PluginWindowInfo = ContractResult<typeof CMD.PLUGIN_WINDOW_LIST>[number];
export type PluginWindowDisplay = ContractResult<typeof CMD.PLUGIN_WINDOW_DISPLAYS>[number];
export type PluginWindowOpenRequest = ContractArgs<typeof CMD.PLUGIN_WINDOW_OPEN>["request"];
export type PluginWindowTargetRequest = ContractArgs<typeof CMD.PLUGIN_WINDOW_CLOSE>["request"];
export type PluginWindowPositionRequest = ContractArgs<
  typeof CMD.PLUGIN_WINDOW_SET_POSITION
>["request"];
export type PluginWindowChangedPayload =
  HostEventPayloadMap[typeof EVENT.HOST.PLUGIN_WINDOW_CHANGED];

/** 当前前端是否运行在插件窗口壳页（label `plugin-window-*`）里。 */
export function isPluginWindowShell(): boolean {
  return currentWindowLabel().startsWith(WINDOW_LABEL.PLUGIN_WINDOW_PREFIX);
}

export function openPluginWindow(request: PluginWindowOpenRequest) {
  return invokeCmd(CMD.PLUGIN_WINDOW_OPEN, { request });
}

export function closePluginWindow(request: PluginWindowTargetRequest): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WINDOW_CLOSE, { request });
}

export function focusPluginWindow(request: PluginWindowTargetRequest): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WINDOW_FOCUS, { request });
}

/** 只改调用方自己的窗口；返回宿主拼好前缀后的完整标题。 */
export function setPluginWindowTitle(title: string) {
  return invokeCmd(CMD.PLUGIN_WINDOW_SET_TITLE, { title });
}

export function setPluginWindowLayout(layoutId: string) {
  return invokeCmd(CMD.PLUGIN_WINDOW_SET_LAYOUT, { layoutId });
}

/**
 * 壳页启动：取会话，同时装上本窗口的账号作用域令牌。
 *
 * 壳页不走 AppShell，每个窗口又是独立的 JS 环境，不在这里装令牌的话，storage / blob /
 * AI 等带 `scopeToken` 的写请求会一律抛 `ACCOUNT_SCOPE_TOKEN_UNAVAILABLE`。令牌没拿到就
 * 整体失败（壳页显示错误卡片），不挂插件页。换号时宿主 `close_all` 关掉全部插件窗口，
 * 所以壳页不处理令牌更替。
 */
export async function bootstrapPluginWindow(): Promise<PluginWindowBootstrap> {
  const [bootstrap] = await Promise.all([
    invokeCmd(CMD.PLUGIN_WINDOW_BOOTSTRAP),
    initializeAccountScopeToken(),
  ]);
  return bootstrap;
}

/** 工作区窗口的「插件窗口」列表（插件窗口自己调用会被宿主拒绝）。 */
export function listPluginWindows() {
  return invokeCmd(CMD.PLUGIN_WINDOW_LIST);
}

export function setPluginWindowPosition(request: PluginWindowPositionRequest): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WINDOW_SET_POSITION, { request });
}

export function listPluginWindowDisplays() {
  return invokeCmd(CMD.PLUGIN_WINDOW_DISPLAYS);
}

/** 无框窗口拖动：壳页代插件调用现有的 `window_start_dragging`。 */
export function startCurrentWindowDragging(): Promise<void> {
  return invokeCmd(CMD.WINDOW_START_DRAGGING);
}

/**
 * 壳页就绪后显示自己（宿主隐藏建窗）。只作用于调用方自己的窗口，可重复调用；
 * 壳页迟迟不调时宿主会超时兜底显示。
 */
export function revealCurrentPluginWindow(): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WINDOW_REVEAL);
}

/** 用户在宿主外壳上点关闭：走系统关闭，宿主记为 `reason = user`。 */
export function closeCurrentWindow(): Promise<void> {
  return invokeCmd(CMD.WINDOW_CLOSE);
}

/**
 * 只有主窗口能让出插件窗口置顶；单测 / 浏览器预览里直接跳过。
 *
 * 安全弹窗遍布各处，运行期判定走 {@link hasTauriWindow}，不依赖各单测对 `./invoke` 的 mock。
 */
export function canYieldPluginWindowTopmost(): boolean {
  return hasTauriWindow() && isMainWindow();
}

/** `suspend=true` 取租约（返回租约号），`suspend=false` 带租约号释放。 */
export function yieldPluginWindowTopmost(suspend: boolean, lease: string | null) {
  return invokeCmd(CMD.PLUGIN_WINDOW_YIELD_TOPMOST, { suspend, lease });
}

/** 登录闸门只由主窗口表态；单测 / 浏览器预览 / 其它窗口里直接跳过。 */
export function ownsPluginWindowAuthGate(): boolean {
  return hasTauriWindow() && isMainWindow();
}

/**
 * 告诉宿主主窗口是否已进入主界面：`false` 关掉全部插件窗口；`true` 由宿主自己核对已登录后
 * 按常驻名单重开（用户 11-18 定：未登录不显示插件窗口）。
 */
export function setPluginWindowAuthGate(signedIn: boolean): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WINDOW_AUTH_GATE, { signedIn });
}

export function listenPluginWindowChanged(
  handler: (payload: PluginWindowChangedPayload) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(EVENT.HOST.PLUGIN_WINDOW_CHANGED, (event) => handler(event.payload));
}
