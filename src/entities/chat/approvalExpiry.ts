/**
 * 确认卡失效与合卡（Q-286）的线上常量，与 sidecar `app/agent/services/approval_pending.py` 同值。
 *
 * - `POST /tool-approval` 作答时卡片已不在等待：回 `{success: false, code: APPROVAL_NOT_PENDING, reason}`；
 *   reason 存进审批段 metadata 的 `expiredReason`，失效卡据此说明原因。
 * - `tool_permission_settled` 的 outcome 是 sidecar `ApprovalOutcome`，映射成卡片状态。
 */
export const APPROVAL_NOT_PENDING = "APPROVAL_NOT_PENDING";

export const APPROVAL_ENDED_REASON = {
  TIMEOUT: "timeout",
  STREAM_ENDED: "stream_ended",
  UNKNOWN: "unknown",
} as const;

type EndedReasons = typeof APPROVAL_ENDED_REASON;
export type ApprovalEndedReason = EndedReasons[keyof EndedReasons];

const ENDED_REASONS = new Set<string>(Object.values(APPROVAL_ENDED_REASON));

/** 认不出的原因返回 undefined（失效卡照旧显示通用说明）。 */
export function asApprovalEndedReason(value: unknown): ApprovalEndedReason | undefined {
  return typeof value === "string" && ENDED_REASONS.has(value)
    ? (value as ApprovalEndedReason)
    : undefined;
}

/** 审批段 metadata 里失效原因的键。 */
export const EXPIRED_REASON_METADATA_KEY = "expiredReason";

/** sidecar `ApprovalOutcome` → 卡片状态；认不出的结果按失效处理（工具没有执行）。 */
export const SETTLED_OUTCOME_STATUS: Readonly<Record<string, "approved" | "denied" | "expired">> = {
  approved: "approved",
  rejected: "denied",
  timeout: "expired",
};
