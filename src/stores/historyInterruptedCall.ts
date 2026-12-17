/**
 * 没有结果的工具调用在下一轮历史里配什么占位结果。
 *
 * 回放给 sidecar 的调用带参数原串 `wire_args`（保留原样，不改写以免缓存前缀漂移）；原串不是完整 JSON
 * 对象时 sidecar 解析失败会退回空参数 `{}`，模型便以为自己发了一个空参数的调用。所以结果文案按调用
 * 的实际情况说清楚：
 * - 参数原串不完整：调用没有执行，参数不可信，需要重新发起完整调用；
 * - 本轮被中断（流结束收尾时打了取消标记）：可能没执行、也可能部分生效，先核实；
 * - 其余（旧记录、结果段丢失）：沿用「结果未记录」。
 */
import type { ChatSegment, HistoryToolCall } from "../entities/chat/types";
import { TOOL_CALL_CANCELLED_META } from "../features/chat/tool-output/cancelledHints";
import {
  INTERRUPTED_PARTIAL_TOOL_RESULT_TEXT,
  INTERRUPTED_TOOL_RESULT_TEXT,
} from "./interruptedTurnConstants";
import { getToolCallSegmentId } from "./renderTurns";

/** 工具段没有存下结果时发给模型的占位：说清楚执行情况未知、要先核实，避免模型原样重试。 */
export const MISSING_TOOL_RESULT_TEXT =
  "[结果未记录：这次调用的回执没有保存下来，不代表成功或失败。" +
  "先核实它是否已生效（读文件、查状态），再决定是否重试；不要原样重复调用。]";

/** 参数原串非空、却不是完整的 JSON 对象：参数还在流式生成时这一轮就停了。 */
export function isPartialToolArgs(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return !parsed || typeof parsed !== "object" || Array.isArray(parsed);
  } catch {
    return true;
  }
}

/** 同一调用的各 tool_call 段里，有一段被流结束收尾打了取消标记即视为被中断。 */
function wasCancelled(group: readonly ChatSegment[], callId: string): boolean {
  return group.some(
    (segment) =>
      getToolCallSegmentId(segment) === callId &&
      segment.metadata?.[TOOL_CALL_CANCELLED_META] === true,
  );
}

export function missingToolResultText(
  group: readonly ChatSegment[],
  toolCall: HistoryToolCall,
): string {
  if (isPartialToolArgs(toolCall.wire_args)) return INTERRUPTED_PARTIAL_TOOL_RESULT_TEXT;
  if (wasCancelled(group, toolCall.id)) return INTERRUPTED_TOOL_RESULT_TEXT;
  return MISSING_TOOL_RESULT_TEXT;
}
