/**
 * 0.4.6 插件包裹从独立窗口拖到主窗口：两条命令的 args / result 契约与宿主事件的 payload。
 *
 * 宿主源头在 `src-tauri/src/plugin/window/chip_drag/types.rs`，前端类型一律来自
 * `src/generated/commands.ts`（`codegen:commands` 生成），这里只转出并补两组运行时常量。
 *
 * 经 `CommandContracts extends` 合并；命令名常量登记在 `commands.ts` 的 `CMD`。
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type {
  CommandSignatures as G,
  PluginChipDragSignal,
  PluginChipDragWindowSignalKind,
} from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

export type {
  PluginChipDragPoint,
  PluginChipDragPollRequest,
  PluginChipDragPollResult,
  PluginChipDragSignal,
  PluginChipDragSignalRequest,
  PluginChipDragSignalResult,
  PluginChipDragWindowSignalKind,
  PluginChipDragWindowSignalPayload,
} from "../generated/commands";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

/**
 * 壳页信号的取值（类型是生成的 `PluginChipDragSignal`）。`release`：轮询发现主键松开，
 * 宿主再读一次主键与光标，落在主窗口内就把落点交主窗口插入，否则取消。
 */
export const PLUGIN_CHIP_DRAG_SIGNAL = {
  CANCEL: "cancel",
  RELEASE: "release",
} as const satisfies Record<string, PluginChipDragSignal>;

/** 宿主 → 主窗口的信号种类取值（类型是生成的 `PluginChipDragWindowSignalKind`）。 */
export const PLUGIN_CHIP_DRAG_WINDOW_SIGNAL_KIND = {
  MOVE: "move",
  CANCEL: "cancel",
} as const satisfies Record<string, PluginChipDragWindowSignalKind>;

export interface PluginChipDragCommandContracts {
  plugin_chip_drag_poll: {
    args: { request: P<"pluginChipDragPoll">[0] };
    result: R<"pluginChipDragPoll">;
  };
  plugin_chip_drag_signal: {
    args: { request: P<"pluginChipDragSignal">[0] };
    result: R<"pluginChipDragSignal">;
  };
}
