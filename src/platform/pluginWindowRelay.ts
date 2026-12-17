/**
 * Q459 窗口中继的前端封装（`docs/events.md` §2.57）。业务代码一律经这里调两条命令、订阅两个事件，
 * 不直接 `invokeCmd` / `listen`。
 *
 * - 插件窗口壳页：{@link invokePluginWindowRelay} 发请求，{@link listenPluginWindowRelayEvent} 收回推；
 * - 主窗口：{@link listenPluginWindowRelayRequest} 收请求，{@link pluginWindowRelayMain} 报就绪 / 卸下 /
 *   应答 / 回推。宿主按调用方 label 判谁能调哪条，这里不再判。
 *
 * 请求载荷带消息正文：这里和调用方都不打 `params`。
 */
import { CMD } from "./commands";
import { EVENT } from "./events";
import { invokeCmd } from "./invoke";
import { listenHostEventInWindow, type UnlistenFn } from "./listen";
import type {
  PluginWindowRelayEventPayload,
  PluginWindowRelayInvokeRequest,
  PluginWindowRelayMainRequest,
  PluginWindowRelayMainResult,
  PluginWindowRelayOutcome,
  PluginWindowRelayRequestPayload,
} from "./pluginWindowRelayCommands";

export type {
  PluginWindowRelayError,
  PluginWindowRelayEventPayload,
  PluginWindowRelayInvokeRequest,
  PluginWindowRelayMainRequest,
  PluginWindowRelayMainResult,
  PluginWindowRelayOutcome,
  PluginWindowRelayRequestPayload,
} from "./pluginWindowRelayCommands";
export { PLUGIN_WINDOW_RELAY_OP } from "./pluginWindowRelayCommands";

/** 壳页：把一条请求交宿主转主窗口；主窗口不可用时命令以 `PLUGIN_AGENT_LITE_UNAVAILABLE` 拒绝。 */
export function invokePluginWindowRelay(
  request: PluginWindowRelayInvokeRequest,
): Promise<PluginWindowRelayOutcome> {
  return invokeCmd(CMD.PLUGIN_WINDOW_RELAY_INVOKE, { request });
}

/** 主窗口：就绪 / 卸下 / 应答 / 回推。 */
export function pluginWindowRelayMain(
  request: PluginWindowRelayMainRequest,
): Promise<PluginWindowRelayMainResult> {
  return invokeCmd(CMD.PLUGIN_WINDOW_RELAY_MAIN, { request });
}

/** 主窗口：收插件窗口经宿主转来的请求（宿主只 `emit_to` 主窗口）。 */
export function listenPluginWindowRelayRequest(
  handler: (payload: PluginWindowRelayRequestPayload) => void,
): Promise<UnlistenFn> {
  return listenHostEventInWindow(EVENT.HOST.PLUGIN_WINDOW_RELAY_REQUEST, (event) =>
    handler(event.payload),
  );
}

/** 壳页：收主窗口回推、宿主按授权投给本窗口的事件（插件窗口里自动走 `plugin_window_listen`）。 */
export function listenPluginWindowRelayEvent(
  handler: (payload: PluginWindowRelayEventPayload) => void,
): Promise<UnlistenFn> {
  return listenHostEventInWindow(EVENT.HOST.PLUGIN_WINDOW_RELAY_EVENT, (event) =>
    handler(event.payload),
  );
}
