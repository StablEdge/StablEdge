/**
 * 「已结束」里的派出记录行（待办历史 F3b，界面稿 1 ③）：我派给同事、但那一次没做成（被拒绝、收回、
 * 系统收回、失效、撤回、改派、没派出）。任务本身可能还开着（用户 11-22 定），行是「那一次派出」，
 * 不是任务，所以不进 `IssueListRow`、不进分组和页签外的任何地方，只在已结束页签和任务行按时间穿插。
 * 「我拒绝的」（F4，`declinedRows`）是另一种记录行，筛选、穿插、计数和这里共用一套（`RecordRow`）。
 * 纯函数，不碰 store 与 i18n。
 */
import type { IssueDispatchRecord, IssueRecord } from "../../../generated/commands";
import { DISPATCH_ROW_ID_PREFIX } from "../colleague/dispatchRecordConstants";
import {
  isUnfinishedDispatch,
  recordEndedAt,
  recordPeerName,
} from "../colleague/dispatchRecordLogic";
import { COLLEAGUE_SOURCE } from "../intake/constants";
import { endedAtOf } from "./endedDays";
import type { DispatchRecordRow, EndedRow, RecordRow } from "./endedRowTypes";
import { FILTER_ALL } from "./filterConstants";
import type { IssueListRow } from "./groupRows";
import { UNKNOWN_PEER } from "./historyFacetConstants";
import type { FacetCounts } from "./historyFacets";
import { queryTokens, sourceTagOf, type IssueFilterState } from "./issueFilter";

export type { DispatchRecordRow, EndedRow, RecordRow } from "./endedRowTypes";

/** 两种记录行合在一起，结束得晚的在前。 */
export function sortRecordRows(rows: readonly RecordRow[]): RecordRow[] {
  return [...rows].sort((a, b) => b.endedAt - a.endedAt);
}

/** 派出未成的记录转成行，对应任务不在本机列表里的（已删除等）不画；结束得晚的在前。 */
export function dispatchRecordRows(
  records: readonly IssueDispatchRecord[],
  issues: readonly IssueRecord[],
): DispatchRecordRow[] {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const rows: DispatchRecordRow[] = [];
  for (const record of records) {
    const issue = byId.get(record.issueId);
    if (!issue || !isUnfinishedDispatch(record)) continue;
    rows.push({
      kind: "dispatch",
      id: `${DISPATCH_ROW_ID_PREFIX}${record.anchorHistoryId}`,
      record,
      issue,
      endedAt: recordEndedAt(record),
      peer: recordPeerName(record) || UNKNOWN_PEER,
    });
  }
  return rows.sort((a, b) => b.endedAt - a.endedAt);
}

/** 记录行的标题、来源与原因：派出记录看对应任务，我拒绝的看派任务本身（来源是同事）。 */
function recordFields(row: RecordRow) {
  return row.kind === "dispatch"
    ? { title: row.issue.title, source: row.issue.source, reason: row.record.reason ?? "" }
    : { title: row.offer.title, source: COLLEAGUE_SOURCE, reason: row.offer.reason };
}

/**
 * 记录行过不过当前筛选：结论选了别的一项时不画；方向派出记录算「我派出的」、我拒绝的算
 * 「派给我的」；对方、来源照常；关键词搜标题、来源、对方名字和原因（`extraText` 给翻译过的
 * 来源名等）。
 */
export function recordMatchesFilter(
  row: RecordRow,
  filter: IssueFilterState,
  extraText: readonly string[] = [],
): boolean {
  if (filter.outcome !== FILTER_ALL && filter.outcome !== row.kind) return false;
  const direction = row.kind === "dispatch" ? "sent" : "received";
  if (filter.direction !== FILTER_ALL && filter.direction !== direction) return false;
  if (filter.peer !== null && filter.peer !== row.peer) return false;
  const fields = recordFields(row);
  if (filter.source !== FILTER_ALL && sourceTagOf(fields.source) !== filter.source) return false;
  const tokens = queryTokens(filter.query);
  if (tokens.length === 0) return true;
  const text = [fields.title, fields.source, row.peer, fields.reason, ...extraText]
    .join("\n")
    .toLocaleLowerCase();
  return tokens.every((token) => text.includes(token));
}

/** 任务行和记录行按结束时间穿插（都已各自按时间倒序），同一时刻任务行在前。 */
export function mergeEndedRows(
  issueRows: readonly IssueListRow[],
  recordRows: readonly RecordRow[],
): EndedRow[] {
  const merged: EndedRow[] = [];
  let i = 0;
  let r = 0;
  while (i < issueRows.length || r < recordRows.length) {
    const issue = issueRows[i];
    const record = recordRows[r];
    if (issue !== undefined && (record === undefined || endedAtOf(issue) >= record.endedAt)) {
      merged.push(issue);
      i += 1;
    } else if (record !== undefined) {
      merged.push(record);
      r += 1;
    }
  }
  return merged;
}

/** chips 与对方名单的件数补上记录行（筛选前的）：「全部」、记录各项和对方条数。 */
export function withRecordCounts(
  counts: FacetCounts,
  recordRows: readonly RecordRow[],
): FacetCounts {
  if (recordRows.length === 0) return counts;
  const peers = new Map(counts.peers.map((peer) => [peer.name, peer.count]));
  const record = { ...counts.record };
  for (const row of recordRows) {
    peers.set(row.peer, (peers.get(row.peer) ?? 0) + 1);
    record[row.kind] += 1;
  }
  return {
    ...counts,
    total: counts.total + recordRows.length,
    record,
    peers: [...peers]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}
