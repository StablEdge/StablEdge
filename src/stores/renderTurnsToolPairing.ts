import type { ChatSegment, RenderTurn } from "../entities/chat/types";
import { getToolCallSegmentId } from "./renderTurnsSegments";
import { toolCallFromSegment } from "./renderTurnsToolCards";
import {
  EXECUTED_METADATA_KEY,
  SHELL_OUTCOME_METADATA_KEY,
} from "./streamHandlers/toolSegmentMetadata";

export function mergeRenderToolCall<
  T extends {
    toolCallId: string;
    toolName: string;
    input: string;
    output?: string;
    failed?: boolean;
    cancelled?: boolean;
  },
>(current: T, incoming: T): T {
  return {
    ...current,
    toolName: incoming.toolName || current.toolName,
    input: incoming.input || current.input,
    output: incoming.output ?? current.output,
    failed: incoming.failed ?? current.failed,
    cancelled: incoming.cancelled ?? current.cancelled,
  };
}

/** `tool_call` 段：同 id 的调用合并，连续调用并入同一个 tool_call part。 */
export function applyToolCallSegment(existing: RenderTurn, segment: ChatSegment): void {
  const toolCall = toolCallFromSegment(segment, getToolCallSegmentId(segment));
  const existingIdx = existing.toolCalls.findIndex(
    (call) => call.toolCallId === toolCall.toolCallId,
  );
  if (existingIdx >= 0) {
    existing.toolCalls[existingIdx] = mergeRenderToolCall(
      existing.toolCalls[existingIdx],
      toolCall,
    );
  } else {
    existing.toolCalls.push(toolCall);
  }
  const lastPart = existing.parts[existing.parts.length - 1];
  if (lastPart && lastPart.type === "tool_call") {
    const partIdx = lastPart.toolCalls.findIndex((call) => call.toolCallId === toolCall.toolCallId);
    if (partIdx >= 0) {
      lastPart.toolCalls[partIdx] = mergeRenderToolCall(lastPart.toolCalls[partIdx], toolCall);
    } else {
      lastPart.toolCalls.push(toolCall);
    }
  } else {
    existing.parts.push({
      type: "tool_call",
      seqNo: segment.seqNo,
      toolCalls: [toolCall],
    });
  }
}

/** `tool_result` 段：回填到同 id 的调用；找不到对应调用时补一张只有结果的卡片。 */
export function applyToolResultSegment(existing: RenderTurn, segment: ChatSegment): void {
  const toolCallId = segment.toolCallId ?? "";
  const idx = existing.toolCalls.findIndex((call) => call.toolCallId === toolCallId);
  // 结构化结束原因 / 未执行标记只在帧上带了时才有；老段不加这些键，渲染项与以前一致。
  const shellOutcome = segment.metadata?.[SHELL_OUTCOME_METADATA_KEY];
  const notExecuted = segment.metadata?.[EXECUTED_METADATA_KEY] === false;
  const result = {
    output: segment.content,
    ...(shellOutcome ? { shellOutcome } : {}),
    ...(notExecuted ? { executed: false } : {}),
  };
  const resolvedCall =
    idx >= 0
      ? { ...existing.toolCalls[idx], ...result }
      : { toolCallId, toolName: segment.toolName ?? "", input: "", ...result };
  if (idx >= 0) {
    existing.toolCalls[idx] = resolvedCall;
  } else {
    existing.toolCalls.push(resolvedCall);
  }

  let updatedPart = false;
  for (let i = existing.parts.length - 1; i >= 0; i -= 1) {
    const part = existing.parts[i];
    if (part.type !== "tool_call") continue;
    const callIdx = part.toolCalls.findIndex((call) => call.toolCallId === toolCallId);
    if (callIdx >= 0) {
      part.toolCalls[callIdx] = resolvedCall;
      updatedPart = true;
      break;
    }
  }
  if (!updatedPart) {
    existing.parts.push({
      type: "tool_call",
      seqNo: segment.seqNo,
      toolCalls: [resolvedCall],
    });
  }
}
