/**
 * 「已结束」页签里画的行类型（待办历史 F3b / F4 / F6）。单独成文件：`dispatchRecordRows` 要用 `endedDays.endedAtOf`
 * 排序，`endedDays` 又要这些类型，放在任何一边都会互相引用（check:circular）。只放类型，不放逻辑。
 */
import type { IssueDispatchRecord, IssueRecord } from "../../../generated/commands";
import type { DeclinedOfferRow } from "./declinedRows";
import type { IssueListRow } from "./groupRows";

export interface DispatchRecordRow {
  kind: "dispatch";
  /** `dispatch:<历史 id>`，和任务 id 分开。 */
  id: string;
  record: IssueDispatchRecord;
  issue: IssueRecord;
  endedAt: number;
  /** 对方名字；取不到时为 `UNKNOWN_PEER`（显示「同事」）。 */
  peer: string;
}

/** 记录行：不是本机任务的结局。`kind` 就是它在结论 chips 里的那一项（`RECORD_FILTER_KEYS`）。 */
export type RecordRow = DispatchRecordRow | DeclinedOfferRow;

/** 已结束页签里画的行：任务行和记录行。 */
export type EndedRow = IssueListRow | RecordRow;
