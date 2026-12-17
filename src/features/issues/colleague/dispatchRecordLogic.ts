/**
 * 派出记录的显示换算（待办历史 F3b）：对方名字、原因、记录行第二行那句话。纯函数，翻译由调用方传。
 */
import type { IssueDispatchRecord, IssueRecord } from "../../../generated/commands";
import { ENDED_STATUSES } from "../list/constants";
import { cancelReasonKey } from "./cancelReason";
import {
  DISPATCH_RECORD_KEY,
  UNFINISHED_DISPATCH_OUTCOMES,
  type DispatchIssueState,
} from "./dispatchRecordConstants";
import { colleagueInfoOf, isSelfAssignee } from "./kindGuards";

type Translate = (key: string, values?: Record<string, unknown>) => string;

export function isUnfinishedDispatch(record: Pick<IssueDispatchRecord, "outcome">): boolean {
  return UNFINISHED_DISPATCH_OUTCOMES.has(record.outcome);
}

/** 记录算在哪个时间：结束了看结束时间，没结束（或只在映射里结束的）看派出时间。 */
export function recordEndedAt(record: Pick<IssueDispatchRecord, "endedAt" | "dispatchedAt">) {
  return record.endedAt ?? record.dispatchedAt;
}

/** 对方显示名；宿主取不到（改派后旧映射被覆盖、派发失败）时为空串，显示时换「同事」。 */
export function recordPeerName(record: Pick<IssueDispatchRecord, "assigneeDisplay">): string {
  return record.assigneeDisplay?.trim() ?? "";
}

export function recordPeerLabel(
  record: Pick<IssueDispatchRecord, "assigneeDisplay">,
  t: Translate,
) {
  return recordPeerName(record) || t(DISPATCH_RECORD_KEY.peerUnknown);
}

/** 原因：系统收回只有原因码，按码出文案；其余用正文；都没有为空串。 */
export function recordReason(
  record: Pick<IssueDispatchRecord, "reason" | "reasonCode">,
  t: Translate,
): string {
  const key = cancelReasonKey(record.reasonCode);
  if (key) return t(key);
  return record.reason?.trim() ?? "";
}

/** 任务现在怎样：已结束 / 还在我手上 / 改派给了别的同事 / 交给了 Agent 或对话。 */
export function dispatchIssueState(issue: IssueRecord): DispatchIssueState {
  if (ENDED_STATUSES.includes(issue.status)) return "ended";
  if (isSelfAssignee(issue)) return "self";
  return colleagueInfoOf(issue) ? "reassigned" : "other";
}

/** 「派给 李四 · 被拒绝：本周排满了」。 */
export function recordLine(record: IssueDispatchRecord, t: Translate): string {
  const reason = recordReason(record, t);
  const values = {
    name: recordPeerLabel(record, t),
    outcome: t(DISPATCH_RECORD_KEY.outcome(record.outcome)),
    reason,
  };
  return t(reason ? DISPATCH_RECORD_KEY.lineReason : DISPATCH_RECORD_KEY.line, values);
}

/** 记录行第二行的后半句：「任务还在你手上」「已改派给 吴九」等。 */
export function recordStateText(issue: IssueRecord, t: Translate): string {
  const state = dispatchIssueState(issue);
  const name = colleagueInfoOf(issue)?.assigneeDisplay.trim() || t(DISPATCH_RECORD_KEY.peerUnknown);
  return t(DISPATCH_RECORD_KEY.state(state), { name });
}
