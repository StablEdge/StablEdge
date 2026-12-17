import { describe, expect, it } from "vitest";
import type { IssueColleagueInfo, IssueRecord } from "../../../generated/commands";
import { DAY_MS } from "../constants";
import { issueRecord } from "../issueTestFixtures";
import { FILTER_ALL } from "./filterConstants";
import { issueRow, type IssueListRow } from "./groupRows";
import { UNKNOWN_PEER } from "./historyFacetConstants";
import {
  directionOf,
  dueKeyOf,
  facetCounts,
  facetsForView,
  outcomeKeyOf,
  peerOf,
  rowMatchesFacets,
} from "./historyFacets";
import { EMPTY_ISSUE_FILTER, isFilterActive, type IssueFilterState } from "./issueFilter";

// 本地时间某天中午，离日界线足够远，不受时区影响。
const NOW = new Date(2025, 10, 23, 12, 0).getTime();

const colleague = (role: string, assigneeDisplay: string): IssueColleagueInfo =>
  ({
    shareUuid: "s-1",
    requestId: "r-1",
    role,
    assigneeUserUuid: "u-2",
    assigneeDisplay,
    status: "approved",
    statusAt: NOW,
    reason: null,
    reasonCode: null,
    suggestUserUuid: null,
    submittedSummary: null,
  }) as IssueColleagueInfo;

const ended = (id: string, over: Partial<IssueRecord> = {}): IssueListRow =>
  issueRow(issueRecord({ id, status: "ended", endedAt: NOW, ...over }));
const open = (id: string, dueAt: number | null): IssueListRow =>
  issueRow(issueRecord({ id, status: "idle", dueAt }));
const filterOf = (patch: Partial<IssueFilterState>): IssueFilterState => ({
  ...EMPTY_ISSUE_FILTER,
  ...patch,
});
const ids = (rows: readonly IssueListRow[]) => rows.map((row) => row.id);

describe("待办历史筛选维度（F1）", () => {
  it("五种结局并成三类结论；没有结局的老数据算不做了 / 关闭；没结束的没有结论", () => {
    expect(outcomeKeyOf(ended("a", { outcome: "completed" }))).toBe("completed");
    expect(outcomeKeyOf(ended("b", { outcome: "merged" }))).toBe("completed");
    expect(outcomeKeyOf(ended("c", { outcome: "cancelled" }))).toBe("cancelled");
    expect(outcomeKeyOf(ended("d", { outcome: "closed" }))).toBe("dropped");
    expect(outcomeKeyOf(ended("e", { outcome: "dropped" }))).toBe("dropped");
    expect(outcomeKeyOf(ended("f", { outcome: null }))).toBe("dropped");
    expect(outcomeKeyOf(open("g", null))).toBeNull();
  });

  it("方向与对方按同事派任务映射；名字为空归「名字未知」；不涉及同事为 null", () => {
    const sent = ended("s", { colleague: colleague("assigner", "李四") });
    const got = ended("r", { colleague: colleague("assignee", " 王五 ") });
    const nameless = ended("n", { colleague: colleague("assigner", "") });
    const mine = ended("m");
    expect([directionOf(sent), directionOf(got), directionOf(mine)]).toEqual([
      "sent",
      "received",
      null,
    ]);
    expect([peerOf(sent), peerOf(got), peerOf(nameless), peerOf(mine)]).toEqual([
      "李四",
      "王五",
      UNKNOWN_PEER,
      null,
    ]);
  });

  it("截止快筛：没结束的已逾期 / 今天到期；已结束和没截止的都不算", () => {
    expect(dueKeyOf(open("late", NOW - 2 * DAY_MS), NOW)).toBe("overdue");
    expect(dueKeyOf(open("today", NOW + 60_000), NOW)).toBe("dueToday");
    expect(dueKeyOf(open("later", NOW + 3 * DAY_MS), NOW)).toBeNull();
    expect(dueKeyOf(open("none", null), NOW)).toBeNull();
    expect(dueKeyOf(ended("done", { dueAt: NOW - 2 * DAY_MS }), NOW)).toBeNull();
  });

  it("各维度只在自己的视图生效，换视图时视为全部", () => {
    const chosen = filterOf({
      outcome: "cancelled",
      direction: "sent",
      peer: "李四",
      due: "overdue",
    });
    expect(facetsForView(chosen, "done")).toEqual({ ...chosen, due: FILTER_ALL });
    expect(facetsForView(chosen, "overview")).toEqual({
      ...EMPTY_ISSUE_FILTER,
      due: "overdue",
    });
    expect(isFilterActive(facetsForView(chosen, "sent"))).toBe(false);
  });

  it("多个维度同时生效取交集", () => {
    const rows = [
      ended("a", { outcome: "completed", colleague: colleague("assigner", "李四") }),
      ended("b", { outcome: "cancelled", colleague: colleague("assigner", "李四") }),
      ended("c", { outcome: "cancelled", colleague: colleague("assignee", "李四") }),
      ended("d", { outcome: "cancelled" }),
    ];
    const filter = filterOf({ outcome: "cancelled", direction: "sent", peer: "李四" });
    expect(ids(rows.filter((row) => rowMatchesFacets(row, filter, NOW)))).toEqual(["b"]);
    expect(ids(rows.filter((row) => rowMatchesFacets(row, EMPTY_ISSUE_FILTER, NOW)))).toEqual(
      ids(rows),
    );
  });

  it("件数：结论、截止各自计数，对方按条数多的在前", () => {
    const counts = facetCounts(
      [
        ended("a", { outcome: "completed", colleague: colleague("assigner", "王五") }),
        ended("b", { outcome: "merged", colleague: colleague("assigner", "李四") }),
        ended("c", { outcome: "closed", colleague: colleague("assignee", "李四") }),
        open("d", NOW - DAY_MS),
      ],
      NOW,
    );
    expect(counts.total).toBe(4);
    expect(counts.outcome).toEqual({ completed: 2, cancelled: 0, dropped: 1 });
    expect(counts.due).toEqual({ overdue: 1, dueToday: 0 });
    expect(counts.peers).toEqual([
      { name: "李四", count: 2 },
      { name: "王五", count: 1 },
    ]);
  });
});
