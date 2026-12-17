/**
 * 外部任务来源（0.4.6 P8）的纯函数：外部摘要、类型文案键、拒绝原因校验、错误码分类。
 * 不依赖宿主类型以外的运行时模块，界面和测试都可以直接引。
 */
import type { IntakeExtSummary, IntakeItem } from "../../generated/commands";

/** 拒绝原因上限（与宿主 `issue_ext_decide` 的校验一致）。 */
export const EXT_REASON_MAX = 500;

/** 宿主 ObjectKind 的小写值。 */
export const EXT_OBJECT_KIND = {
  TASK: "task",
  APPROVAL: "approval",
  ISSUE: "issue",
  CHANGE_REQUEST: "change_request",
} as const;

/** 界面上的类型文案后缀：合并请求统一叫 review。 */
export type ExtKindKey = "task" | "approval" | "issue" | "review";

export function extKindKey(kind: string | null | undefined): ExtKindKey {
  if (kind === EXT_OBJECT_KIND.CHANGE_REQUEST) return "review";
  if (kind === EXT_OBJECT_KIND.APPROVAL || kind === EXT_OBJECT_KIND.ISSUE) return kind;
  return "task";
}

/** 列表行要标「待你审批 / 待你审查」的类型。 */
export function isDecisionKind(kind: string | null | undefined): boolean {
  const key = extKindKey(kind);
  return key === "approval" || key === "review";
}

/** 外部摘要；旧宿主或非外部来源一律为 null。 */
export function extOf(item: IntakeItem | null | undefined): IntakeExtSummary | null {
  return item?.ext ?? null;
}

export function isExtItem(item: IntakeItem | null | undefined): boolean {
  return extOf(item) !== null;
}

/** 拒绝原因按字符（码点）计数。 */
export function reasonLength(reason: string): number {
  return Array.from(reason.trim()).length;
}

/** 拒绝原因要 1–500 字（去掉首尾空白后）。 */
export function isReasonValid(reason: string): boolean {
  const length = reasonLength(reason);
  return length >= 1 && length <= EXT_REASON_MAX;
}

/** 宿主决定的状态（`ExtDecisionView.state` / `IssueExtDecideResult.state`）。 */
export const EXT_DECISION_STATE = {
  RUNNING: "running",
  SUCCEEDED: "succeeded",
  ALREADY_HANDLED: "already_handled",
  FAILED: "failed",
} as const;

/** 宿主收起的原因（`IntakeItem.decisionReason`，`decided_by=host`）。 */
export const EXT_VOID_REASON = {
  SUPERSEDED: "superseded",
  EXPIRED: "expired",
  EXT_DECIDED: "ext_decided",
} as const;

/** `IntakeItem.decidedBy` 的库内取值（宿主 `intake/decision_constants.rs`）：本人决定记 `self`，宿主收起记 `host`。 */
export const DECIDED_BY = { USER: "self", HOST: "host" } as const;

/** 审计上传状态（`ExtDecisionView.auditState`）。 */
export const EXT_AUDIT_STATE = { BLOCKED_REAL_NAME: "blocked_real_name" } as const;

/** `issue_ext_decide` 的错误码（docs/error-codes.md §65）。 */
export const EXT_ERROR = {
  NOT_DECIDABLE: "ISSUE_EXT_NOT_DECIDABLE",
  DECISION_IN_PROGRESS: "ISSUE_EXT_DECISION_IN_PROGRESS",
  DECISION_CONFLICT: "ISSUE_EXT_DECISION_CONFLICT",
  WRITE_UNCONFIRMED: "ISSUE_EXT_WRITE_UNCONFIRMED",
  CLI_UNAVAILABLE: "ISSUE_EXT_CLI_UNAVAILABLE",
  CLI_VERSION_UNSUPPORTED: "ISSUE_EXT_CLI_VERSION_UNSUPPORTED",
  SYNC_NETWORK: "ISSUE_SYNC_NETWORK",
  SYNC_CONFLICT: "ISSUE_SYNC_CONFLICT",
} as const;

/** 决定失败后界面落到哪一屏。 */
export type ExtFailureKind = "notDecidable" | "running" | "conflict" | "unconfirmed" | "failed";

export function extFailureKind(code: string): ExtFailureKind {
  switch (code) {
    case EXT_ERROR.NOT_DECIDABLE:
      return "notDecidable";
    case EXT_ERROR.DECISION_IN_PROGRESS:
      return "running";
    case EXT_ERROR.DECISION_CONFLICT:
      return "conflict";
    case EXT_ERROR.WRITE_UNCONFIRMED:
      return "unconfirmed";
    default:
      return "failed";
  }
}

/** 宿主收起行的说明后缀：superseded / expired / ext_decided.<approve|reject|other>。 */
export function voidedReasonKey(reason: string | null, detail: string | null): string {
  if (reason === EXT_VOID_REASON.EXT_DECIDED) {
    const tail = detail === "approve" || detail === "reject" ? detail : "other";
    return `${EXT_VOID_REASON.EXT_DECIDED}.${tail}`;
  }
  return reason === EXT_VOID_REASON.SUPERSEDED
    ? EXT_VOID_REASON.SUPERSEDED
    : EXT_VOID_REASON.EXPIRED;
}
