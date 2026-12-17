/**
 * 派给同事相关历史的整句（Q275）：
 * - `dispatched` 正文 `colleague:<user_uuid>`：「已派发给 <显示名>」；显示名取本机映射里同一个人的
 *   `assigneeDisplay`，取不到就说「已派发给同事」，不显示 ID。
 * - `dispatch_failed` 正文是错误码（宿主 `HISTORY_KIND_DISPATCH_FAILED`）：「派发失败：<原因>」，
 *   原因只分三档（对方已离开企业 / 不在本企业或账号无效 / 其余一律「没能送达」），不显示码。
 * 其余条目返回 null，照旧「种类 · 正文」。
 */
import type { IssueHistoryEntry, IssueRecord } from "../../../generated/commands";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { colleagueInfoOf } from "./kindGuards";

/** 同宿主 `history_kind::DISPATCHED` 与 `HISTORY_KIND_DISPATCH_FAILED`。 */
export const HISTORY_KIND_DISPATCHED = "dispatched";
export const HISTORY_KIND_DISPATCH_FAILED = "dispatch_failed";
/** 同宿主 `HISTORY_ACTOR_COLLEAGUE_PREFIX`：派给同事时 `dispatched` 正文的前缀。 */
export const HISTORY_COLLEAGUE_PREFIX = "colleague:";

const PREFIX = "issues.history.colleague";
export const HISTORY_SENTENCE_KEY = {
  dispatchedTo: `${PREFIX}.dispatchedTo`,
  dispatchedToSomeone: `${PREFIX}.dispatchedToSomeone`,
  dispatchFailed: `${PREFIX}.dispatchFailed`,
} as const;
/** 派发失败的原因档；`inactive` 是 Q276 新句「对方已离开企业，不能派给他」。 */
export const DISPATCH_FAILED_REASON_KEY = {
  inactive: `${PREFIX}.reason.inactive`,
  unavailable: `${PREFIX}.reason.unavailable`,
  other: `${PREFIX}.reason.other`,
} as const;

/** 码名从同事分享登记点取，用到时才读（登记点与待办模块成环）。 */
function reasonByCode(name: string): string | undefined {
  const code = TEAM_SHARE.codeName;
  if (name === code.PARTY_INACTIVE) return DISPATCH_FAILED_REASON_KEY.inactive;
  if (name === code.RECIPIENT_UNAVAILABLE) return DISPATCH_FAILED_REASON_KEY.unavailable;
  return undefined;
}

export interface HistorySentence {
  key: string;
  /** 插值参数；`reasonKey` 由调用方先翻译再填进 `reason`。 */
  name?: string;
  reasonKey?: string;
}

/** 派发失败原因的 i18n key（按错误码，不认识的一律「没能送达」）。 */
export function dispatchFailedReasonKey(code: string): string {
  const name = TEAM_SHARE.normalizeCode(code);
  return (name && reasonByCode(name)) || DISPATCH_FAILED_REASON_KEY.other;
}

export function colleagueHistorySentence(
  entry: Pick<IssueHistoryEntry, "kind" | "text">,
  issue: IssueRecord | undefined,
): HistorySentence | null {
  if (entry.kind === HISTORY_KIND_DISPATCH_FAILED) {
    return {
      key: HISTORY_SENTENCE_KEY.dispatchFailed,
      reasonKey: dispatchFailedReasonKey(entry.text),
    };
  }
  if (entry.kind !== HISTORY_KIND_DISPATCHED || !entry.text.startsWith(HISTORY_COLLEAGUE_PREFIX)) {
    return null;
  }
  const userUuid = entry.text.slice(HISTORY_COLLEAGUE_PREFIX.length);
  const info = issue ? colleagueInfoOf(issue) : null;
  const name = info && info.assigneeUserUuid === userUuid ? info.assigneeDisplay.trim() : "";
  return name
    ? { key: HISTORY_SENTENCE_KEY.dispatchedTo, name }
    : { key: HISTORY_SENTENCE_KEY.dispatchedToSomeone };
}
