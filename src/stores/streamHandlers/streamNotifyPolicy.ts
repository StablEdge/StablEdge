/**
 * 流帧分发的通知策略与缓冲冲刷顺序（Q-286 1c）。
 *
 * - 看不见的对话的帧在暂缓区间里处理：store 照常改，订阅者最多晚 1 s 统一收到（chatNotifyHold）。
 * - 紧急帧（审批、提问、确认、终止…）一律不暂缓，处理前还先把积压的通知发出去：界面拿到的是
 *   完整的最新状态，审批卡零延迟。
 * - 帧是否「看得见」：父对话在屏幕上，或者 worker 帧对应的子线程在屏幕上（含被单独看着的）。
 */
import {
  SSE_AGENT_EVENT,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
  SSE_TYPE_PING,
} from "../../platform/events";
import { logger } from "../../platform/log";
import { flushChatNotify, holdChatNotify } from "../chatNotifyHold";
import { streamTargetOnScreen } from "./streamFlushWindow";
import type { StreamContext } from "./streamSegments";
import { flushSubagentText, subagentFrameThreadId } from "./streamSubagentTextBuffer";
import { flushStreamText } from "./streamTextBuffer";
import { flushToolDelta } from "./streamToolDeltaBuffer";

/**
 * 不暂缓、并先发出积压通知的帧：要用户处理的卡片（工具审批、提问、方案确认、MCP 放行、
 * 子代理对话提问、轮中注入的子代理结论 / 提问），以及子代理收尾和整轮终止。
 * 跨对话提问（thread_question_*）走宿主事件，不经过流分发，不在此列。
 */
export const URGENT_STREAM_EVENT_TYPES: ReadonlySet<string> = new Set([
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
  SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST,
  SSE_AGENT_EVENT.ASK_USER_QUESTION,
  SSE_AGENT_EVENT.AWAIT_USER_CONFIRM,
  SSE_AGENT_EVENT.MCP_APPROVAL_RELEASED,
  SSE_AGENT_EVENT.WORKER_STATE,
  SSE_AGENT_EVENT.WORKER_DONE,
  SSE_AGENT_EVENT.MIDROUND_DELIVERY_APPLIED,
]);

const MAIN_TEXT_EVENT_TYPES: ReadonlySet<string> = new Set([
  SSE_AGENT_EVENT.TOKEN,
  SSE_AGENT_EVENT.THINKING,
]);

const SUBAGENT_TEXT_EVENT_TYPES: ReadonlySet<string> = new Set([
  SSE_AGENT_EVENT.WORKER_TOKEN,
  SSE_AGENT_EVENT.WORKER_THINKING,
]);

function guarded(step: () => void, what: string, evtType: string): void {
  try {
    step();
  } catch (e) {
    logger.error("[stream] step failed, continuing", what, evtType, e);
  }
}

/**
 * 合帧的顺序保证：除心跳和各缓冲自己的增量帧外，任何事件处理前都先把本对话缓冲的
 * 正文、工具入参、子代理增量写进 store，否则它们会排到本事件新建的段之后。
 * 各缓冲分开冲刷，一个出错不影响其余。
 */
export function flushStreamBuffersBefore(evtType: string, threadId: string): void {
  if (evtType === SSE_TYPE_PING) return;
  if (!MAIN_TEXT_EVENT_TYPES.has(evtType)) {
    guarded(() => flushStreamText(threadId), "flushStreamText", evtType);
  }
  if (evtType !== SSE_AGENT_EVENT.TOOL_DELTA) {
    guarded(() => flushToolDelta(threadId), "flushToolDelta", evtType);
  }
  if (!SUBAGENT_TEXT_EVENT_TYPES.has(evtType)) {
    guarded(() => flushSubagentText(threadId), "flushSubagentText", evtType);
  }
}

function frameSubThreadId(evt: Record<string, unknown>): string | undefined {
  const workerId = typeof evt.worker_id === "string" ? evt.worker_id : "";
  return workerId ? subagentFrameThreadId(evt, workerId) : undefined;
}

/** 按上面的规则处理一帧：紧急帧先发积压再照常处理，看不见的帧在暂缓区间里处理。 */
export function withStreamNotifyPolicy(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  dispatch: () => void,
): void {
  const evtType = typeof evt.type === "string" ? evt.type : "";
  if (URGENT_STREAM_EVENT_TYPES.has(evtType)) {
    flushChatNotify();
    dispatch();
    return;
  }
  if (streamTargetOnScreen(ctx, frameSubThreadId(evt))) dispatch();
  else holdChatNotify(dispatch);
}
