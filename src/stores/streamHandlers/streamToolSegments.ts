/** 工具段累计与增量更新，不持有历史数组。 */
import type { ChatSegment } from "../../entities/chat/types";
import { sortSegments } from "../renderTurnsSegments";
import { inheritStreamFacts, orderedForStorage } from "../segmentFacts";
import type { StreamContext, StreamLocalState } from "./streamSegments";

/** 只更新本地累计状态；`tool_delta` 逐帧调用，写 store 由合帧决定时机。 */
export function recordToolCallState(
  ctx: StreamContext,
  local: StreamLocalState,
  callId: string,
  toolName: string,
  args: string,
) {
  const state = local.toolDeltaStates.get(callId);
  if (state) {
    local.toolDeltaStates.set(callId, { ...state, toolName: toolName || state.toolName, args });
    return;
  }
  local.toolDeltaStates.set(callId, {
    // 模型可以在下一轮复用调用编号；不能把参数和代判来源写回旧轮。
    segmentId: `seg-${ctx.threadId}-${ctx.assistantTurnId}-delta-${callId}`,
    toolCallId: callId,
    toolName,
    args,
  });
}

/** 工具段首帧也沿用有序历史。不重排旧段时，审批和提问仍在相同位置。 */
export function appendToolOutput(current: ChatSegment[], segment: ChatSegment): ChatSegment[] {
  const next = current.concat(segment);
  if (!orderedForStorage(current) || (current.at(-1)?.seqNo ?? -Infinity) >= segment.seqNo) {
    return sortSegments(next);
  }
  if (segment.segType !== "tool_call" && segment.segType !== "tool_result") return next;
  return inheritStreamFacts(current, next);
}

/** 只为本次新建的唯一工具段缓存位置；水合、撤回等导致位置变化时回退原来的按 id 查找。 */
export function updateToolArguments(
  current: ChatSegment[],
  state: { segmentId: string; indexHint?: number },
  update: (segment: ChatSegment) => ChatSegment,
): ChatSegment[] | null {
  const index = state.indexHint;
  const previous = index === undefined ? undefined : current[index];
  if (index !== undefined && previous?.id === state.segmentId && previous.segType === "tool_call") {
    const next = current.slice();
    const changed = update(previous);
    next[index] = changed;
    if (
      changed.seqNo !== previous.seqNo ||
      changed.createdAt !== previous.createdAt ||
      changed.segType !== previous.segType
    ) {
      return next;
    }
    return inheritStreamFacts(current, next);
  }
  if (!current.some((segment) => segment.id === state.segmentId)) return null;
  return current.map((segment) => (segment.id === state.segmentId ? update(segment) : segment));
}
