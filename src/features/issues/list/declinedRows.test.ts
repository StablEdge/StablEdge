import { describe, expect, it } from "vitest";
import type { IssueDispatchRecord } from "../../../generated/commands";
import type { DeclinedOffer } from "../colleague/declinedOffers";
import { askAgainDraft, declinedLine, declinedPeerLabel } from "../colleague/declinedOfferText";
import { COLLEAGUE_SOURCE } from "../intake/constants";
import { issueRecord } from "../issueTestFixtures";
import { declinedIssueLike, declinedRows } from "./declinedRows";
import {
  dispatchRecordRows,
  mergeEndedRows,
  recordMatchesFilter,
  sortRecordRows,
  withRecordCounts,
} from "./dispatchRecordRows";
import { endedAtOf } from "./endedDays";
import { issueRow } from "./groupRows";
import { UNKNOWN_PEER } from "./historyFacetConstants";
import { facetCounts } from "./historyFacets";
import { EMPTY_ISSUE_FILTER, type IssueFilterState } from "./issueFilter";

const NOW = 1_700_000_000_000;

function declined(uuid: string, overrides: Partial<DeclinedOffer> = {}): DeclinedOffer {
  return {
    shareUuid: uuid,
    title: "门店巡检照片归档",
    assignerUuid: "u-zhang",
    assignerName: "张三",
    createdAt: NOW - 100,
    declinedAt: NOW,
    reason: "不是我负责的区域",
    suggestName: "",
    revoked: false,
    ...overrides,
  };
}

function dispatch(anchor: string, endedAt: number): IssueDispatchRecord {
  return {
    issueId: "iss-1",
    assigneeUserUuid: "u-1",
    assigneeDisplay: "李四",
    dispatchedAt: endedAt - 10,
    outcome: "declined",
    endedAt,
    reason: null,
    reasonCode: null,
    anchorHistoryId: anchor,
  };
}

const echo = (key: string, values?: Record<string, unknown>) =>
  values ? `${key}${JSON.stringify(values)}` : key;
const filterOf = (patch: Partial<IssueFilterState>) => ({ ...EMPTY_ISSUE_FILTER, ...patch });

describe("我拒绝的行（待办历史 F4）", () => {
  it("每条一行，id 带前缀，按拒绝时间倒序；名字取不到归「同事」", () => {
    const rows = declinedRows([
      declined("a", { declinedAt: NOW - 50 }),
      declined("b", { assignerName: "" }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["declined:b", "declined:a"]);
    expect(rows[0].peer).toBe(UNKNOWN_PEER);
    expect(endedAtOf(rows[1])).toBe(NOW - 50);
  });

  it("来源和类型按同事派来的任务画", () => {
    const [row] = declinedRows([declined("a")]);
    expect(declinedIssueLike(row)).toMatchObject({ kind: "offer", source: COLLEAGUE_SOURCE });
  });

  it("筛选：只在「全部」和「我拒绝的」里；方向算派给我的；对方、原因可搜", () => {
    const [row] = declinedRows([declined("a")]);
    expect(recordMatchesFilter(row, EMPTY_ISSUE_FILTER)).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ outcome: "declined" }))).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ outcome: "dispatch" }))).toBe(false);
    expect(recordMatchesFilter(row, filterOf({ outcome: "completed" }))).toBe(false);
    expect(recordMatchesFilter(row, filterOf({ direction: "received" }))).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ direction: "sent" }))).toBe(false);
    expect(recordMatchesFilter(row, filterOf({ peer: "张三" }))).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ peer: "李四" }))).toBe(false);
    expect(recordMatchesFilter(row, filterOf({ query: "负责 巡检" }))).toBe(true);
    expect(recordMatchesFilter(row, filterOf({ query: "无关" }))).toBe(false);
  });

  it("派出记录选「我拒绝的」时不画", () => {
    const [row] = dispatchRecordRows([dispatch("h1", NOW)], [issueRecord()]);
    expect(recordMatchesFilter(row, filterOf({ outcome: "declined" }))).toBe(false);
  });

  it("两种记录合在一起按时间排，再和任务行穿插", () => {
    const records = sortRecordRows([
      ...dispatchRecordRows([dispatch("h1", NOW - 30)], [issueRecord()]),
      ...declinedRows([declined("a", { declinedAt: NOW - 10 })]),
    ]);
    const issueRows = [issueRow(issueRecord({ id: "x", status: "ended", endedAt: NOW - 20 }))];
    expect(mergeEndedRows(issueRows, records).map((row) => row.id)).toEqual([
      "declined:a",
      "x",
      "dispatch:h1",
    ]);
  });

  it("件数：「全部」「我拒绝的」和对方都加上", () => {
    const base = facetCounts([], NOW);
    const rows = sortRecordRows([
      ...dispatchRecordRows([dispatch("h1", NOW)], [issueRecord()]),
      ...declinedRows([declined("a"), declined("b")]),
    ]);
    const counts = withRecordCounts(base, rows);
    expect(counts.total).toBe(base.total + 3);
    expect(counts.record).toEqual({ dispatch: 1, declined: 2 });
    expect(counts.peers).toEqual([
      { name: "张三", count: 2 },
      { name: "李四", count: 1 },
    ]);
  });

  it("显示：第二句带不带原因、名字兜底、草稿带标题", () => {
    expect(declinedLine(declined("a"), echo)).toMatch(/^issues\.declined\.lineReason\{/);
    expect(declinedLine(declined("a", { reason: "" }), echo)).toMatch(/^issues\.declined\.line\{/);
    expect(declinedPeerLabel({ assignerName: "" }, echo)).toBe("issues.dispatchRecord.peerUnknown");
    expect(askAgainDraft({ title: "门店巡检" }, echo)).toBe(
      'issues.declined.draft{"title":"门店巡检"}',
    );
  });
});
