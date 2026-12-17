/**
 * 0.4.6 插件包裹跨窗口拖拽的宿主事件（`docs/events.md`「插件包裹跨窗口拖拽」一节）。
 *
 * 只定义拖拽自己的常量与 payload 映射，由 `pluginWindowRelayEvents.ts` 展开进 `RELAY_HOST_EVENT`、
 * 继承进 `RelayHostEventPayloadMap`，再经 `events.ts` 并入 `EVENT.HOST` / `HostEventPayloadMap`；
 * 调用方照旧写 `EVENT.HOST.PLUGIN_CHIP_DRAG_WINDOW_SIGNAL`。事件名的值来自
 * `src/generated/ipc_constants.ts`，payload 类型来自 `src/generated/commands.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type { PluginChipDragWindowSignalPayload } from "../generated/commands";

export const CHIP_DRAG_HOST_EVENT = {
  /** 宿主 → 主窗口：跨窗口拖拽的 move / cancel（只 `emit_to` 主窗口，不要应答）。 */
  PLUGIN_CHIP_DRAG_WINDOW_SIGNAL: HOST_EVENT.PLUGIN_CHIP_DRAG_WINDOW_SIGNAL,
} as const;

/** `CHIP_DRAG_HOST_EVENT.*` → payload 类型的映射，经 `RelayHostEventPayloadMap` 并入。 */
export interface ChipDragHostEventPayloadMap {
  [CHIP_DRAG_HOST_EVENT.PLUGIN_CHIP_DRAG_WINDOW_SIGNAL]: PluginChipDragWindowSignalPayload;
}
