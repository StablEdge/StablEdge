/**
 * 本轮结论判定（权威实现；Rust 侧同一规则见 `src-tauri/src/recall/final_reply.rs`）。
 *
 * segType `assistant_final` 表示「助手的可见正文」，不表示「本轮最终回答」：token 帧一律写成它，
 * 再按 `modelIterationId` 每次迭代切一段，所以工具调用前的进度话（如 "Now toggle to English."）
 * 和最后的结论都是 assistant_final。这里只做读时推导，不改 segType、不改库：
 *
 * 1. 进度段：同一轮里有 `modelIterationId` 相同的 tool_call 段的非空正文段；
 * 2. 旧数据（没有 modelIterationId，或是历史重建用的 `__legacy__` 键）退回按位置判定：同一轮里
 *    这段之后还有 tool_call 段就是进度段；
 * 3. 本轮结论：本轮所有非进度、非空正文段按顺序拼接；一段都没有（中止、出错，或关键话写在带工具
 *    调用的那次迭代里）时退回本轮最后一段非空正文；
 * 4. 审批卡、提问卡等其他段不影响判定。
 *
 * 「同一轮」与 `isTurnOfStream` 同口径：root 回合加上插话后的续答回合 `<root>-run-N`。
 * 共用夹具：`protocol/recall-v1/final-reply-vectors.json`。
 */
import type { ChatSegment } from "./historyTypes";
import { isTurnOfStream } from "./userSteer";

/** 历史重建给缺迭代 id 的段用的占位键（`historyAssistantTurn.ts`），按「没有迭代 id」处理。 */
export const LEGACY_ITERATION_KEY = "__legacy__";

const TEXT_SEG_TYPE = "assistant_final";
const TOOL_CALL_SEG_TYPE = "tool_call";

/** 判定只用到的字段；夹具与持久化段都满足。 */
export type FinalReplySegment = Pick<ChatSegment, "segType" | "content"> &
  Partial<Pick<ChatSegment, "turnId" | "modelIterationId">>;

function hasText(segment: FinalReplySegment): boolean {
  return segment.segType === TEXT_SEG_TYPE && segment.content.trim() !== "";
}

function iterationOf(segment: FinalReplySegment): string | null {
  const iteration = segment.modelIterationId;
  return iteration && iteration !== LEGACY_ITERATION_KEY ? iteration : null;
}

/** `segments` 里属于以 `rootTurnId` 为 assistant 回合的那一轮的段（含 `-run-N` 续答），保持原顺序。 */
export function turnSegmentsOf<T extends FinalReplySegment>(
  segments: readonly T[],
  rootTurnId: string | null | undefined,
): T[] {
  return segments.filter((segment) => isTurnOfStream(segment.turnId, rootTurnId));
}

/** `segment` 是不是本轮的进度段；`turnSegments` 是它所在那一轮的全部段（按顺序）。 */
export function isInterimAssistantText(
  segment: FinalReplySegment,
  turnSegments: readonly FinalReplySegment[],
): boolean {
  if (!hasText(segment)) return false;
  const iteration = iterationOf(segment);
  if (iteration) {
    return turnSegments.some(
      (other) => other.segType === TOOL_CALL_SEG_TYPE && other.modelIterationId === iteration,
    );
  }
  const position = turnSegments.indexOf(segment);
  if (position < 0) return false;
  return turnSegments.slice(position + 1).some((other) => other.segType === TOOL_CALL_SEG_TYPE);
}

/** 本轮结论文本；`turnSegments` 是一轮的全部段（按顺序）。没有任何非空正文时返回空串。 */
export function turnFinalReplyText(turnSegments: readonly FinalReplySegment[]): string {
  const texts = turnSegments.filter(hasText);
  const finals = texts.filter((segment) => !isInterimAssistantText(segment, turnSegments));
  if (finals.length > 0) return finals.map((segment) => segment.content).join("");
  return texts.at(-1)?.content ?? "";
}

/** 整条线程里 `rootTurnId` 这一轮的结论文本（先按 `isTurnOfStream` 归组）。 */
export function finalReplyTextOfTurn(
  segments: readonly FinalReplySegment[],
  rootTurnId: string | null | undefined,
): string {
  return turnFinalReplyText(turnSegmentsOf(segments, rootTurnId));
}
