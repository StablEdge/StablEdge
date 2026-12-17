/**
 * Q459 窗口中继的两个宿主事件（`docs/events.md` §2.57）。
 *
 * 与 `authEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。0.4.6 插件包裹跨窗口拖拽的事件也挂在这里：
 * `pluginChipDragEvents.ts` 只定义拖拽自己的常量与 payload 映射，由本文件展开 / 继承后并入。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import { CHIP_DRAG_HOST_EVENT, type ChipDragHostEventPayloadMap } from "./pluginChipDragEvents";
import type {
  PluginWindowRelayEventPayload,
  PluginWindowRelayRequestPayload,
} from "./pluginWindowRelayCommands";

export const RELAY_HOST_EVENT = {
  /** 宿主 → 主窗口：插件窗口发来一条要主窗口代发的请求（只 `emit_to` 主窗口，载荷带正文）。 */
  PLUGIN_WINDOW_RELAY_REQUEST: HOST_EVENT.PLUGIN_WINDOW_RELAY_REQUEST,
  /** 宿主 → 插件窗口：主窗口回推的 `agent.lite.run` / `account.changed`（宿主按授权定目标）。 */
  PLUGIN_WINDOW_RELAY_EVENT: HOST_EVENT.PLUGIN_WINDOW_RELAY_EVENT,
  ...CHIP_DRAG_HOST_EVENT, // 0.4.6 插件包裹跨窗口拖拽，见 pluginChipDragEvents.ts。
} as const;

/** `RELAY_HOST_EVENT.*` → payload 类型的映射（含包裹拖拽），并入 `HostEventPayloadMap`。 */
export interface RelayHostEventPayloadMap extends ChipDragHostEventPayloadMap {
  [RELAY_HOST_EVENT.PLUGIN_WINDOW_RELAY_REQUEST]: PluginWindowRelayRequestPayload;
  [RELAY_HOST_EVENT.PLUGIN_WINDOW_RELAY_EVENT]: PluginWindowRelayEventPayload;
}
