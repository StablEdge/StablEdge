/**
 * 定时轮结束后的结局判定（纯函数）：用户在定时行停止 → cancelled；本轮出了错误条 → failed（带错误码）；
 * 本轮有工具回执是硬例外被拦 → needs_attention（带被拦的 kind 清单）；否则 succeeded，
 * 摘要取本轮结论（`entities/chat/finalReply`：不含工具调用前的进度话；普通权限拒绝时模型按回执
 * 说明原因，原因随摘要带上）。
 * 输入框停止与插话（`user_stop` / `user_insert`）前端不单独识别：报 succeeded 时宿主按中断原因改记 cancelled。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { isTurnOfStream } from "../../entities/chat/userSteer";
import { finalReplyTextOfTurn } from "../../entities/chat/finalReply";
import type { ChatErrorNotice } from "../../stores/chatState";
import type { RunSettlement } from "../../platform/threadSchedule";
import {
  HARD_EXCEPTION_RECEIPT_PATTERN,
  RUN_OUTCOME,
  SCHEDULE_ERROR_CODE,
  SCHEDULE_SUMMARY_MAX_CHARS,
} from "./constants";

/** 本轮工具回执里被拦下的硬例外 kind（去重、按出现顺序）。 */
export function hardExceptionKinds(segments: readonly ChatSegment[], rootTurnId: string): string[] {
  const kinds = new Set<string>();
  for (const segment of segments) {
    if (segment.segType !== "tool_result" || !isTurnOfStream(segment.turnId, rootTurnId)) continue;
    for (const match of segment.content.matchAll(HARD_EXCEPTION_RECEIPT_PATTERN)) {
      kinds.add(match[1]);
    }
  }
  return [...kinds];
}

function turnSummary(segments: readonly ChatSegment[], rootTurnId: string): string | null {
  const reply = finalReplyTextOfTurn(segments, rootTurnId).trim();
  return reply ? reply.slice(0, SCHEDULE_SUMMARY_MAX_CHARS) : null;
}

export interface TurnEndFacts {
  segments: readonly ChatSegment[];
  /** 本轮 assistant 回合 id（插话后的续答回合 `-run-N` 也算本轮）。 */
  rootTurnId: string;
  streamId: string;
  errorNotice: ChatErrorNotice | undefined;
  /** 用户在定时行上点了停止。 */
  cancelled: boolean;
}

export function settlementOfTurn(facts: TurnEndFacts): RunSettlement {
  if (facts.cancelled) return { outcome: RUN_OUTCOME.CANCELLED };
  const summary = turnSummary(facts.segments, facts.rootTurnId);
  const notice = facts.errorNotice;
  if (notice && notice.streamId === facts.streamId) {
    return {
      outcome: RUN_OUTCOME.FAILED,
      errorCode: notice.detail.code || SCHEDULE_ERROR_CODE.RUN_INTERRUPTED,
      summary,
    };
  }
  const kinds = hardExceptionKinds(facts.segments, facts.rootTurnId);
  if (kinds.length > 0) {
    return { outcome: RUN_OUTCOME.NEEDS_ATTENTION, attentionReason: kinds, summary };
  }
  return { outcome: RUN_OUTCOME.SUCCEEDED, summary };
}
