/**
 * 一轮结束（done / error / aborted，含宿主兜底与看门狗合成的本地帧）时，把本轮还挂着「进行中」的段收尾。
 *
 * - 每段写上轮次结束时间；
 * - 仍是 running 的压缩过程段转 `failed` 并带中断标记：压缩再也不会回来，卡片以中性「已中断」定格；
 * - 本轮没跑完（用户停止 / 出错断开）时，还没有 tool_result 的 tool_call 打取消标记；
 * - 未回答的提问、仍 pending 的工具审批就地失效（阻塞图运行的两类卡片，流走到终点后不会再被认领）。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { isTurnOfStream } from "../../entities/chat/userSteer";
import { TOOL_CALL_CANCELLED_META } from "../../features/chat/tool-output/cancelledHints";
import {
  COMPACT_INTERRUPTED_META,
  COMPACT_STATUS_FAILED,
  COMPACT_STATUS_RUNNING,
  TURN_ENDED_AT_META,
} from "../interruptedTurnConstants";

/** 本轮还没有 tool_result 的 tool_call 段（按段 id）：工具结果再也回不来了。 */
export function unansweredToolCallSegmentIds(
  segments: readonly ChatSegment[],
  turnId: string,
): Set<string> {
  const turn = segments.filter((s) => isTurnOfStream(s.turnId, turnId));
  const answered = new Set(
    turn.filter((s) => s.segType === "tool_result").map((s) => s.toolCallId),
  );
  const unanswered = turn.filter((s) => s.segType === "tool_call" && !answered.has(s.toolCallId));
  return new Set(unanswered.map((s) => s.id));
}

function isRunningCompact(segment: ChatSegment): boolean {
  return (
    segment.segType === "compact_status" &&
    (segment.metadata?.status ?? COMPACT_STATUS_RUNNING) === COMPACT_STATUS_RUNNING
  );
}

export function withTurnEndedAt(
  segment: ChatSegment,
  endedAt: number,
  cancelled = false,
): ChatSegment {
  return {
    ...segment,
    metadata: {
      ...segment.metadata,
      [TURN_ENDED_AT_META]: endedAt,
      ...(cancelled ? { [TOOL_CALL_CANCELLED_META]: true } : {}),
      ...(isRunningCompact(segment)
        ? { status: COMPACT_STATUS_FAILED, [COMPACT_INTERRUPTED_META]: true }
        : {}),
      ...(segment.segType === "ask_question" && !segment.metadata?.answer
        ? { answerExpired: true }
        : {}),
      ...(segment.segType === "tool_permission" &&
      (segment.metadata?.status ?? "pending") === "pending"
        ? { status: "expired" }
        : {}),
    },
  };
}

/**
 * 收尾以 `turnId` 为 root 的那条流的全部段（含插话后的续答回合）；其它轮次原样返回。
 * `incomplete` 为真（用户停止 / 出错）时给没有结果的工具调用打取消标记。
 */
export function settleStreamTurnSegments(
  segments: readonly ChatSegment[],
  turnId: string,
  endedAt: number,
  incomplete: boolean,
): ChatSegment[] {
  const cancelled = incomplete ? unansweredToolCallSegmentIds(segments, turnId) : null;
  return segments.map((segment) =>
    isTurnOfStream(segment.turnId, turnId)
      ? withTurnEndedAt(segment, endedAt, cancelled?.has(segment.id) ?? false)
      : segment,
  );
}
