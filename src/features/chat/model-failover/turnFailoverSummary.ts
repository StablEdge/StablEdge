/**
 * 一轮里发生过的兜底切换汇总（0.4.6-2）：从这一轮的 `model_failover` 提示段读出。
 *
 * - 错误条诊断报告用它写「实际应答模型」与「尝试过的兜底模型」两行；
 * - 错误条的「换个模型」候选用它排除这一轮已经试过的模型；
 * - 轮次结束时用它判断要不要顺带刷新模型目录（这一轮遇到过模型不可用）。
 */
import type { ChatSegment, ModelFailoverMetadata } from "../../../entities/chat/types";
import { isTurnOfStream } from "../../../entities/chat/userSteer";
import { FAILOVER_FAILED_META_KEY, FAILOVER_REASON, NOTICE_SEG_TYPES } from "./constants";

export interface TurnFailoverSummary {
  /** 最后一次切换的目标（这一轮最后在用的模型）；没切换过为空串。 */
  respondedModel: string;
  /** 依次试过的模型：首个 from，之后每次切换的 to；去重、保序。 */
  triedModels: string[];
  /** 这一轮是否有过 reason=model_unavailable 的切换。 */
  hadModelUnavailable: boolean;
}

export const EMPTY_TURN_FAILOVER_SUMMARY: TurnFailoverSummary = Object.freeze({
  respondedModel: "",
  triedModels: [],
  hadModelUnavailable: false,
}) as TurnFailoverSummary;

function failoverMetaOf(segment: ChatSegment): ModelFailoverMetadata | null {
  if (segment.segType !== NOTICE_SEG_TYPES.MODEL_FAILOVER) return null;
  return (segment.metadata ?? null) as ModelFailoverMetadata | null;
}

/** 这一轮（`turnId` 及其插话续答回合）的兜底切换段，按出现顺序。 */
export function turnFailoverSegments(
  segments: readonly ChatSegment[],
  turnId: string,
): ChatSegment[] {
  return segments.filter(
    (seg) => isTurnOfStream(seg.turnId, turnId) && failoverMetaOf(seg) !== null,
  );
}

/**
 * 把这一轮最后一条兜底切换段标为「切过去的模型也没成功」。
 *
 * 给了 `toModel` 时只在那条段的目标正是它时才标（又从它切走的情形）；切回主模型的段不标。
 * 没有可标的段时原样返回同一个数组。
 */
export function markLastFailoverFailed(
  segments: ChatSegment[],
  turnId: string,
  toModel?: string,
): ChatSegment[] {
  const last = turnFailoverSegments(segments, turnId).at(-1);
  const meta = last ? failoverMetaOf(last) : null;
  if (!last || !meta || meta.reason === FAILOVER_REASON.PRIMARY_RESTORED) return segments;
  if (meta.failoverFailed === true) return segments;
  if (toModel !== undefined && meta.toModel !== toModel) return segments;
  const marked = { ...last, metadata: { ...last.metadata, [FAILOVER_FAILED_META_KEY]: true } };
  return segments.map((seg) => (seg === last ? marked : seg));
}

export function summarizeTurnFailover(
  segments: readonly ChatSegment[],
  turnId: string,
): TurnFailoverSummary {
  const metas = turnFailoverSegments(segments, turnId)
    .map(failoverMetaOf)
    .filter((meta): meta is ModelFailoverMetadata => meta !== null)
    // 切回主模型不是故障切换：不算「试过的兜底模型」。
    .filter((meta) => meta.reason !== FAILOVER_REASON.PRIMARY_RESTORED);
  if (metas.length === 0) return EMPTY_TURN_FAILOVER_SUMMARY;
  const tried = [metas[0]?.fromModel ?? "", ...metas.map((meta) => meta.toModel)];
  return {
    respondedModel: metas.at(-1)?.toModel ?? "",
    triedModels: [...new Set(tried.filter(Boolean))],
    hadModelUnavailable: metas.some((meta) => meta.reason === FAILOVER_REASON.MODEL_UNAVAILABLE),
  };
}
