import { describe, expect, it } from "vitest";
import { intakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { FILTER_ALL } from "./filterConstants";
import { buildRows, intakeRow, issueRow, type IssueListRow } from "./groupRows";
import {
  EMPTY_ISSUE_FILTER,
  assigneeFilterKeyOf,
  filterIssueRows,
  isFilterActive,
  queryTokens,
  sourceTagOf,
  type IssueFilterState,
} from "./issueFilter";
import { rowSearchText } from "./rowSearchText";

const MANUAL = issueRow(issueRecord({ id: "m", title: "整理 Q3 销售数据", source: "manual" }));
const GITHUB = issueRow(
  issueRecord({ id: "g", title: "导出 PDF 中文乱码", source: "github", status: "awaiting_answer" }),
);
const SELF = issueRow(
  issueRecord({ id: "s", title: "订会议室", source: "feishu_project", assigneeKind: "self" }),
);
const PENDING = intakeRow(intakeItem({ id: "in", title: "登录页白屏", actorDisplay: "赵磊" }));
const ROWS: IssueListRow[] = [PENDING, MANUAL, GITHUB, SELF];

const filterOf = (patch: Partial<IssueFilterState>): IssueFilterState => ({
  ...EMPTY_ISSUE_FILTER,
  ...patch,
});
const ids = (rows: readonly IssueListRow[]) => rows.map((row) => row.id);
const t = (key: string) => key;

describe("issueFilter", () => {
  it("没有筛选时原样返回同一个数组", () => {
    expect(isFilterActive(EMPTY_ISSUE_FILTER)).toBe(false);
    expect(filterIssueRows(ROWS, EMPTY_ISSUE_FILTER)).toBe(ROWS);
    expect(isFilterActive(filterOf({ query: "   " }))).toBe(false);
  });

  it("关键词不分大小写、按空白拆词且各词都要命中", () => {
    expect(queryTokens("  PDF  乱码 ")).toEqual(["pdf", "乱码"]);
    expect(ids(filterIssueRows(ROWS, filterOf({ query: "pdf 乱码" })))).toEqual(["g"]);
    expect(ids(filterIssueRows(ROWS, filterOf({ query: "pdf 会议" })))).toEqual([]);
  });

  it("关键词能搜到来源键与调用方给的来源名、负责人、发起人", () => {
    expect(ids(filterIssueRows(ROWS, filterOf({ query: "github" })))).toEqual(["in", "g"]);
    const search = (row: IssueListRow) => rowSearchText(row, t, () => undefined);
    expect(ids(filterIssueRows(ROWS, filterOf({ query: "赵磊" }), search))).toEqual(["in"]);
    expect(ids(filterIssueRows(ROWS, filterOf({ query: "filter.assignee.self" }), search))).toEqual(
      ["s"],
    );
  });

  it("负责对话名能搜到", () => {
    const search = (row: IssueListRow) =>
      rowSearchText(row, t, (id) => (id === "thread-exec" ? "桌面端专员" : undefined));
    expect(ids(filterIssueRows(ROWS, filterOf({ query: "桌面端" }), search))).toEqual(["m", "g"]);
  });

  it("同事负责：同事名字与「同事」能搜到，不再算 Agent", () => {
    const colleague = issueRow({
      ...issueRecord({ id: "c", title: "写周报" }),
      assigneeKind: "colleague",
      assigneeThreadId: null,
      colleague: { shareUuid: "s-1", assigneeDisplay: "王五" },
    } as unknown as ReturnType<typeof issueRecord>);
    const rows = [...ROWS, colleague];
    const search = (row: IssueListRow) => rowSearchText(row, t, () => undefined);
    expect(ids(filterIssueRows(rows, filterOf({ query: "王五" }), search))).toEqual(["c"]);
    expect(ids(filterIssueRows(rows, filterOf({ query: "assignee.colleague" }), search))).toEqual([
      "c",
    ]);
    expect(rowSearchText(colleague, t, () => undefined)).not.toContain(
      "issues.list.filter.assignee.agent",
    );
  });

  it("按对方搜索（F5）：改回自己后的接收人、派给我的派发人、接入记录里的发起人都能搜到", () => {
    const withColleague = (id: string, role: string, name: string) =>
      issueRow({
        ...issueRecord({ id, title: "写周报", assigneeKind: "self" }),
        colleague: { shareUuid: `s-${id}`, role, assigneeDisplay: name },
      } as unknown as ReturnType<typeof issueRecord>);
    const declined = withColleague("d", "assigner", "王五");
    const received = withColleague("r", "assignee", "陈思远");
    const fromIm = issueRow(issueRecord({ id: "im", title: "订会议室", assigneeKind: "self" }));
    const rows = [...ROWS, declined, received, fromIm];
    const names = new Map([["im", "飞书小李"]]);
    const search = (row: IssueListRow) =>
      rowSearchText(
        row,
        t,
        () => undefined,
        (id) => names.get(id),
      );
    expect(ids(filterIssueRows(rows, filterOf({ query: "王五" }), search))).toEqual(["d"]);
    expect(ids(filterIssueRows(rows, filterOf({ query: "陈思远" }), search))).toEqual(["r"]);
    expect(ids(filterIssueRows(rows, filterOf({ query: "小李" }), search))).toEqual(["im"]);
    expect(rowSearchText(fromIm, t, () => undefined)).not.toContain("飞书小李");
  });

  it("按来源筛：手动归本人，飞书项目归飞书，不认识的来源不归类", () => {
    expect(sourceTagOf("manual")).toBe("self");
    expect(sourceTagOf("feishu_project")).toBe("feishu");
    expect(sourceTagOf("unknown_source")).toBeNull();
    expect(ids(filterIssueRows(ROWS, filterOf({ source: "self" })))).toEqual(["m"]);
    expect(ids(filterIssueRows(ROWS, filterOf({ source: "feishu" })))).toEqual(["s"]);
    expect(ids(filterIssueRows(ROWS, filterOf({ source: "github" })))).toEqual(["in", "g"]);
  });

  it("规格表里的外部平台按 tagGroup 归类，归不进现有类别的算外部平台，表外的键仍不归类", () => {
    expect(sourceTagOf("feishu_task")).toBe("feishu");
    expect(sourceTagOf("feishu_approval")).toBe("feishu");
    expect(sourceTagOf("gitlab_issue")).toBe("external");
    expect(sourceTagOf("linear_issue")).toBe("external");
    expect(sourceTagOf("dingtalk_todo")).toBe("external");
    // UB 待办镜像存的 `stabledge` 不在规格表里，保持原样不归类。
    expect(sourceTagOf("stabledge")).toBeNull();
    expect(sourceTagOf("github")).toBe("github");
  });

  it("按状态组与负责人筛；待接入算未指派", () => {
    expect(ids(filterIssueRows(ROWS, filterOf({ group: "answer" })))).toEqual(["g"]);
    expect(ids(filterIssueRows(ROWS, filterOf({ group: "intake" })))).toEqual(["in"]);
    expect(assigneeFilterKeyOf(PENDING)).toBe("none");
    expect(ids(filterIssueRows(ROWS, filterOf({ assignee: "none" })))).toEqual(["in"]);
    expect(ids(filterIssueRows(ROWS, filterOf({ assignee: "self" })))).toEqual(["s"]);
  });

  it("多项筛选同时生效，清空回到全部", () => {
    const both = filterOf({ source: "github", assignee: "agent" });
    expect(ids(filterIssueRows(ROWS, both))).toEqual(["g"]);
    const cleared = { ...EMPTY_ISSUE_FILTER };
    expect(cleared.source).toBe(FILTER_ALL);
    expect(filterIssueRows(ROWS, cleared)).toBe(ROWS);
  });

  it("直接吃 groupRows 的行（结构兼容）", () => {
    const rows = buildRows([intakeItem()], [issueRecord({ title: "修一下登录" })]);
    expect(filterIssueRows(rows, filterOf({ query: "登录" }))).toHaveLength(2);
  });
});
