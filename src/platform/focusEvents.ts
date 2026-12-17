/**
 * 专注（盯梢）宿主事件，详见 docs/events.md §2.19。
 *
 * 与 `threadEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type {
  FocusChangePayload,
  FocusFileEventPayload,
  FocusRemoteInboundPayload,
  FocusTerminalTriggerPayload,
  FocusWatchStoppedPayload,
} from "../generated/commands";

export const FOCUS_HOST_EVENT = {
  /** 专注盯梢的目标画面变了。 */
  FOCUS_CHANGE: HOST_EVENT.FOCUS_CHANGE,
  /** 专注盯梢停了（叫停、目标没了、取帧一直失败）。 */
  FOCUS_WATCH_STOPPED: HOST_EVENT.FOCUS_WATCH_STOPPED,
  /** 专注盯的终端命中关键词或命令非零退出。 */
  FOCUS_TERMINAL_TRIGGER: HOST_EVENT.FOCUS_TERMINAL_TRIGGER,
  FOCUS_REMOTE_INBOUND: HOST_EVENT.FOCUS_REMOTE_INBOUND,
  /** 专注盯的日志文件：新一类报错（带前后文）、同类累计、读取状态。 */
  FOCUS_FILE_EVENT: HOST_EVENT.FOCUS_FILE_EVENT,
} as const;

/** `FOCUS_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface FocusHostEventPayloadMap {
  [FOCUS_HOST_EVENT.FOCUS_CHANGE]: FocusChangePayload;
  [FOCUS_HOST_EVENT.FOCUS_WATCH_STOPPED]: FocusWatchStoppedPayload;
  [FOCUS_HOST_EVENT.FOCUS_TERMINAL_TRIGGER]: FocusTerminalTriggerPayload;
  [FOCUS_HOST_EVENT.FOCUS_REMOTE_INBOUND]: FocusRemoteInboundPayload;
  [FOCUS_HOST_EVENT.FOCUS_FILE_EVENT]: FocusFileEventPayload;
}
