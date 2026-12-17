/**
 * 待办历史的筛选维度（F1，界面稿 1、2）：结论、方向、对方只在「已结束」页签生效，截止快筛只在「总览」。
 * 纯函数，不碰 store 与 i18n。状态存在 `IssueFilterState` 里（同一个「清空」），匹配在这里，
 * 由 `useIssueListPage` 接在 `filterIssueRows` 后面套上。
 */
import { colleagueInfoOf, isAssignedToMe } from "../colleague/kindGuards";
import { describeDue } from "../issueTime";
import { DONE_GROUP, type IssueListView } from "./constants";
import { FILTER_ALL } from "./filterConstants";
import type { IssueListRow } from "./groupRows";
import {
  DUE_FILTER_KEYS,
  OUTCOME_FILTER_FALLBACK,
  OUTCOME_FILTER_KEYS,
  OUTCOME_FILTER_OF,
  RECORD_FILTER_KEYS,
  UNKNOWN_PEER,
  type DirectionFilterKey,
  type DueFilterKey,
  type OutcomeFilterKey,
  type RecordFilterKey,
} from "./historyFacetConstants";
import type { IssueFilterState } from "./issueFilter";

/** 已结束的任务行归哪类结论；不是已结束的任务行为 null。 */
export function outcomeKeyOf(row: IssueListRow): OutcomeFilterKey | null {
  if (row.kind !== "issue" || row.groupKey !== DONE_GROUP) return null;
  const outcome = row.issue.outcome;
  return outcome ? OUTCOME_FILTER_OF[outcome] : OUTCOME_FILTER_FALLBACK;
}

/** 同事派任务：我派出的 / 派给我的；不涉及同事为 null。 */
export function directionOf(row: IssueListRow): DirectionFilterKey | null {
  if (row.kind !== "issue" || !colleagueInfoOf(row.issue)) return null;
  return isAssignedToMe(row.issue) ? "received" : "sent";
}

/**
 * 对方的名字：同事派任务映射里的对方（派出方存接收人、接收方存派发人，拒绝 / 收回后改回自己也还在）。
 * 名字为空时归 `UNKNOWN_PEER`；不涉及同事为 null。
 */
export function peerOf(row: IssueListRow): string | null {
  if (row.kind !== "issue") return null;
  const info = colleagueInfoOf(row.issue);
  if (!info) return null;
  return info.assigneeDisplay.trim() || UNKNOWN_PEER;
}

/** 没结束的行按截止：已逾期 / 今天到期；其余为 null。 */
export function dueKeyOf(row: IssueListRow, now: number): DueFilterKey | null {
  if (row.groupKey === DONE_GROUP || row.dueAt === null) return null;
  const kind = describeDue(row.dueAt, now).kind;
  if (kind === "overdue") return "overdue";
  return kind === "today" ? "dueToday" : null;
}

/**
 * 当前视图用不上的维度视为「全部」：结论 / 方向 / 对方只在已结束，截止只在总览；已结束的弹层里没有
 * 负责人那一段，负责人也视为全部。
 */
export function facetsForView(filter: IssueFilterState, view: IssueListView): IssueFilterState {
  const ended = view === "done";
  return {
    ...filter,
    assignee: ended ? FILTER_ALL : filter.assignee,
    outcome: ended ? filter.outcome : FILTER_ALL,
    direction: ended ? filter.direction : FILTER_ALL,
    peer: ended ? filter.peer : null,
    due: view === "overview" ? filter.due : FILTER_ALL,
  };
}

export function rowMatchesFacets(
  row: IssueListRow,
  filter: IssueFilterState,
  now: number,
): boolean {
  if (filter.outcome !== FILTER_ALL && outcomeKeyOf(row) !== filter.outcome) return false;
  if (filter.direction !== FILTER_ALL && directionOf(row) !== filter.direction) return false;
  if (filter.peer !== null && peerOf(row) !== filter.peer) return false;
  return filter.due === FILTER_ALL || dueKeyOf(row, now) === filter.due;
}

export interface PeerCount {
  name: string;
  count: number;
}

export interface FacetCounts {
  /** 这一视图筛选前的总行数（「全部」后面的数）。 */
  total: number;
  outcome: Record<OutcomeFilterKey, number>;
  /** 记录类（派出未成）的条数；任务行不算，由 `dispatchRecordRows.withRecordCounts` 补上。 */
  record: Record<RecordFilterKey, number>;
  due: Record<DueFilterKey, number>;
  /** 出现过的对方，条数多的在前，同数按名字。 */
  peers: PeerCount[];
}

function zeroCounts<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

/** chips 与对方名单上的件数：按传进来的行算（调用方给这一视图筛选前的行，数字不随筛选跳）。 */
export function facetCounts(rows: readonly IssueListRow[], now: number): FacetCounts {
  const outcome = zeroCounts(OUTCOME_FILTER_KEYS);
  const due = zeroCounts(DUE_FILTER_KEYS);
  const peers = new Map<string, number>();
  for (const row of rows) {
    const outcomeKey = outcomeKeyOf(row);
    if (outcomeKey) outcome[outcomeKey] += 1;
    const dueKey = dueKeyOf(row, now);
    if (dueKey) due[dueKey] += 1;
    const peer = peerOf(row);
    if (peer !== null) peers.set(peer, (peers.get(peer) ?? 0) + 1);
  }
  return {
    total: rows.length,
    outcome,
    record: zeroCounts(RECORD_FILTER_KEYS),
    due,
    peers: [...peers]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}
