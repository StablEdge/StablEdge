/**
 * 0.4.6 插件包裹跨窗口拖拽的前端封装。业务代码一律经这里调两条命令、订阅一个事件。
 *
 * - 插件窗口壳页：{@link pollPluginChipDrag} 每帧问宿主光标位置，{@link signalPluginChipDrag} 取消 / 报松手；
 * - 主窗口：{@link listenPluginChipDragWindowSignal} 收宿主投来的 move / cancel（落下走中继的 end）。
 *
 * 坐标与身份全部由宿主按调用方 label 与会话裁定，这里不传坐标。
 */
import { CMD } from "./commands";
import { EVENT } from "./events";
import { invokeCmd } from "./invoke";
import { listenHostEventInWindow, type UnlistenFn } from "./listen";
import type {
  PluginChipDragPollRequest,
  PluginChipDragPollResult,
  PluginChipDragSignalRequest,
  PluginChipDragSignalResult,
  PluginChipDragWindowSignalPayload,
} from "./pluginChipDragCommands";

export type {
  PluginChipDragPoint,
  PluginChipDragPollRequest,
  PluginChipDragPollResult,
  PluginChipDragSignal,
  PluginChipDragSignalRequest,
  PluginChipDragSignalResult,
  PluginChipDragWindowSignalKind,
  PluginChipDragWindowSignalPayload,
} from "./pluginChipDragCommands";
export {
  PLUGIN_CHIP_DRAG_SIGNAL,
  PLUGIN_CHIP_DRAG_WINDOW_SIGNAL_KIND,
} from "./pluginChipDragCommands";

export function pollPluginChipDrag(
  request: PluginChipDragPollRequest,
): Promise<PluginChipDragPollResult> {
  return invokeCmd(CMD.PLUGIN_CHIP_DRAG_POLL, { request });
}

export function signalPluginChipDrag(
  request: PluginChipDragSignalRequest,
): Promise<PluginChipDragSignalResult> {
  return invokeCmd(CMD.PLUGIN_CHIP_DRAG_SIGNAL, { request });
}

/** 主窗口：收宿主读系统光标后投来的跨窗口拖拽信号。 */
export function listenPluginChipDragWindowSignal(
  handler: (payload: PluginChipDragWindowSignalPayload) => void,
): Promise<UnlistenFn> {
  return listenHostEventInWindow(EVENT.HOST.PLUGIN_CHIP_DRAG_WINDOW_SIGNAL, (event) =>
    handler(event.payload),
  );
}
