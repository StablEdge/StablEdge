import { describe, expect, it } from "vitest";
import type { DispatchOutcome, IssueDispatchRecord } from "../../../generated/commands";
import { dispatchIssueState, recordLine, recordReason } from "../colleague/dispatchRecordLogic";
import { issueRecord } from "../issueTestFixtures";
import {
  dispatchRecordRows,
  mergeEndedRows,
  recordMatchesFilter,
  withRecordCounts,
} from "./dispatchRecordRows";
import { issueRow } from "./groupRows";
import { UNKNOWN_PEER } from "./historyFacetConstants";
import { facetCounts } from "./historyFacets";
import { EMPTY_ISSUE_FILTER, type IssueFilterState } from "./issueFilter";

const NOW = 1_700_000_000_000;

function record(
  anchor: string,
  outcome: DispatchOutcome,
  overrides: Partial<IssueDispatchRecord> = {},
): IssueDispatchRecord {
  return {
    issueId: "iss-1",
    assigneeUserUuid: "u-1",
    assigneeDisplay: "李四",
    dispatchedAt: NOW - 10,
    outcome,
    endedAt: NOW,
    reason: null,
    reasonCode: null,
    anchorHistoryId: anchor,
    ...overrides,
  };
}

const echo = (key: string, values?: Record<string, unknown>) =>
  values ? `${key}${JSON.stringify(values)}` : key;
const filterOf = (patch: Partial<IssueFilterState>) => ({ ...EMPTY_ISSUE_FILTER, ...patch });

describe("派出记录行（待办历史 F3b）", () => {
  it("只留派出未成的、任务还在本机的；结束晚的在前；名字取不到归「同事」", () => {
    const issues = [issueRecord()];
    const rows = dispatchRecordRows(
      [
        record("h1", "declined", { endedAt: NOW - 5 }),
        record("h2", "in_flight", { endedAt: null }),
        record("h3", "approved"),
        record("h4", "recalled", { endedAt: NOW, assigneeDisplay: null }),
        record("h5", "declined", { issueId: "gone" }),
      ],
      issues,
    );
    expect(rows.map((row) => row.id)).toEqual(["dispatch:h4", "dispatch:h1"]);
    expect(rows[0].peer).toBe(UNKNOWN_PEER);
    expect(rows[1].peer).toBe("李四");
  });

  it("没结束时间的按派出时间算", () => {
    const [row] = dispatchRecordRows([record("h1", "gone", { endedAt: null })], [issueRecord()]);
    expect(row.endedAt).toBe(NOW - 10);
  });

  it("筛选：选了任务结局不画；方向只算我派出的；对方、关键词照常", () => {
    const [row] = dispatchRecordRows(
      [record("h1", "declined", { reason: "本周排满了" })],
      [issueRecord({ title: "供应商资质复核" })],
    );
    expect(recordMatchesFilter(row, EMPTY_ISSUE_FILTER)).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ outcome: "dispatch" }))).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ outcome: "completed" }))).toBe(false);
    expect(recordMatchesFilter(row, filterOf({ direction: "received" }))).toBe(false);
    expect(recordMatchesFilter(row, filterOf({ peer: "李四" }))).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ peer: "王五" }))).toBe(false);
    expect(recordMatchesFilter(row, filterOf({ query: "排满" }))).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ query: "资质 李四" }))).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ query: "无关" }))).toBe(false);
  });

  it("和任务行按结束时间穿插，同一时刻任务行在前", () => {
    const issueRows = [
      issueRow(issueRecord({ id: "a", status: "ended", endedAt: NOW })),
      issueRow(issueRecord({ id: "b", status: "ended", endedAt: NOW - 20 })),
    ];
    const records = dispatchRecordRows(
      [record("h1", "declined", { endedAt: NOW }), record("h2", "recalled", { endedAt: NOW - 10 })],
      [issueRecord()],
    );
    expect(mergeEndedRows(issueRows, records).map((row) => row.id)).toEqual([
      "a",
      "dispatch:h1",
      "dispatch:h2",
      "b",
    ]);
  });

  it("件数：全部和派出未成都加上，对方合并计数", () => {
    const base = facetCounts(
      [issueRow(issueRecord({ id: "a", status: "ended", phase: "ended" }))],
      NOW,
    );
    const rows = dispatchRecordRows(
      [record("h1", "declined"), record("h2", "recalled", { assigneeDisplay: "王五" })],
      [issueRecord()],
    );
    const counts = withRecordCounts(base, rows);
    expect(counts.total).toBe(base.total + 2);
    expect(counts.record.dispatch).toBe(2);
    expect(counts.peers.map((peer) => peer.name).sort()).toEqual(["李四", "王五"]);
    expect(withRecordCounts(base, [])).toBe(base);
  });

  it("显示：原因码按文案、正文原样；任务现在的状态", () => {
    expect(recordReason(record("h", "system_cancelled", { reasonCode: "member_left" }), echo)).toBe(
      "issues.colleague.cancelReason.memberLeft",
    );
    expect(recordReason(record("h", "declined", { reason: " 太忙 " }), echo)).toBe("太忙");
    expect(recordLine(record("h", "declined"), echo)).toMatch(/^issues\.dispatchRecord\.line\{/);
    expect(recordLine(record("h", "declined", { reason: "x" }), echo)).toMatch(/lineReason/);
    expect(dispatchIssueState(issueRecord({ status: "ended" }))).toBe("ended");
    expect(dispatchIssueState(issueRecord({ assigneeKind: "self" }))).toBe("self");
    expect(dispatchIssueState(issueRecord({ assigneeKind: "agent" }))).toBe("other");
  });
});
