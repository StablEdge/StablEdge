/**
 * 「待接受」组里的顺序（用户 11-19 定，稿 uiux-1118/colleague-inbox/1-待接受合并列表）：
 * 要我处理的行不分种类，统一按等了多久排，等得最久的在最前；其余的行（已折叠、已处理、
 * 已自动接收）原样跟在后面。和统一条目 `pending/pendingItem` 的排法同一口径。
 * 纯函数；不导入 `groupRows`（它要用这里，免得成环）。
 */
import type { IssueRecord } from "../../../generated/commands";
import { colleagueInfoOf } from "../colleague/kindGuards";
import type { IssueListRowBase } from "./rowTypes";

/**
 * 排序只看这两样：行到达的时间，和任务行带的任务记录（派来的任务、待接入的单没有，
 * 问题行可以是 null）。
 */
export interface WaitingRow extends Pick<IssueListRowBase, "createdAt"> {
  issue?: IssueRecord | null;
}

/**
 * 这一行从什么时候开始等我（毫秒）：派来的任务、待接入的单是到达的时间；被拒绝退回的任务是对方
 * 拒绝的时间（宿主的 `statusAt`，没带出来时用任务的更新时间）。
 */
export function waitingSince(row: WaitingRow): number {
  const issue = row.issue;
  if (!issue) return row.createdAt;
  return colleagueInfoOf(issue)?.statusAt ?? issue.updatedAt;
}

/** `waiting` 判为真的行按等待时长排到最前（时间相同保持原来的先后），其余的行原样跟在后面。 */
export function waitingFirst<Row extends WaitingRow>(
  rows: readonly Row[],
  waiting: (row: Row) => boolean,
): Row[] {
  const first = rows.filter(waiting).sort((a, b) => waitingSince(a) - waitingSince(b));
  return [...first, ...rows.filter((row) => !waiting(row))];
}
