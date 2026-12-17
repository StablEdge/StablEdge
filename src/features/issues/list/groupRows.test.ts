import { describe, expect, it } from "vitest";
import { agentIntakeItem, intakeItem, quietIntakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { quickGroups } from "../quick/quickPanelLogic";
import { todoCount } from "../quick/todoCount";
import { ISSUE_LIST_GROUPS } from "./constants";
import {
  buildRows,
  groupRows,
  intakeRow,
  isSentByMe,
  issueGroupKey,
  issueOrder,
  issueRow,
  shownGroups,
  viewCounts,
  viewIsEmpty,
  viewOfIssue,
} from "./groupRows";

const ANSWER = issueRecord({ id: "a", status: "awaiting_answer" });
const STUCK = issueRecord({ id: "s", status: "stuck" });
const APPROVE = issueRecord({ id: "p", status: "awaiting_review", escalationTier: "push_pr" });
const FAILED = issueRecord({ id: "f", status: "delivery_failed" });
const REVIEW = issueRecord({ id: "r", status: "awaiting_review" });
const RUNNING = issueRecord({ id: "run", status: "running" });
const QUEUED = issueRecord({ id: "q", status: "queued" });
const AGENT_REVIEW = issueRecord({ id: "ar", status: "awaiting_agent_review" });
const IDLE = issueRecord({ id: "i", status: "idle" });
const ENDED = issueRecord({ id: "e", status: "ended", phase: "ended", endedAt: 5 });
const SELF_RUN = issueRecord({ id: "me", status: "running", assigneeKind: "self" });
const EXTERNAL_RUN = issueRecord({
  id: "ext",
  status: "running",
  source: "github",
  dispatchedBySelf: false,
});
/** 外部来源、本人点「接入」后交给 Agent：宿主记了本人派发。 */
const HANDED_OFF = issueRecord({ id: "ho", status: "running", source: "github" });
/** 外部来源自动接入：没有本人派发。 */
const AUTO_ACCEPTED = issueRecord({
  id: "auto",
  status: "queued",
  source: "feishu",
  dispatchedBySelf: false,
});
const ALL = [ANSWER, STUCK, APPROVE, FAILED, REVIEW, RUNNING, QUEUED, AGENT_REVIEW, IDLE, ENDED];
const PENDING = intakeItem();
const DECIDED = intakeItem({ id: "in-2", state: "accepted", issueId: "x" });

describe("issueGroupKey", () => {
  it("把派生状态映射到 9 组（卡住并入等你回答，排队 / Agent 验收并入进行中）", () => {
    expect(ALL.map(issueGroupKey)).toEqual([
      "answer",
      "answer",
      "approve",
      "failed",
      "review",
      "doing",
      "doing",
      "doing",
      "todo",
      "done",
    ]);
  });
});

describe("rows", () => {
  it("待接入行带来源链接，Agent 来源没有", () => {
    expect(intakeRow(PENDING)).toMatchObject({
      kind: "intake",
      groupKey: "intake",
      title: "登录页白屏",
      sourceLink: PENDING.link,
    });
    expect(intakeRow(agentIntakeItem())).toMatchObject({ sourceLink: null, priority: 2 });
  });

  it("任务行沿用宿主推导的 sourceLink", () => {
    const linked = issueRecord({ source: "github", sourceLink: "https://x", intakeId: "in-1" });
    expect(issueRow(linked)).toMatchObject({ source: "github", sourceLink: "https://x" });
  });

  it("待接入排在最前", () => {
    const rows = buildRows([PENDING], [RUNNING, ANSWER]);
    expect(rows.map((row) => row.id)).toEqual(["in-1", "a", "run"]);
  });
});

describe("views", () => {
  const rows = buildRows([PENDING, DECIDED], [...ALL, SELF_RUN, EXTERNAL_RUN]);

  it("总览含除已完成外的 8 组，顺序固定；待接入只数待处理的", () => {
    const groups = groupRows(rows, "overview");
    expect(groups.map((group) => group.key)).toEqual(ISSUE_LIST_GROUPS.slice(0, -1));
    expect(groups[0]).toMatchObject({ key: "intake", count: 1 });
    expect(groups[0]!.rows).toHaveLength(2);
    expect(groups.find((group) => group.key === "answer")!.count).toBe(2);
  });

  it("我派出去的：本人发起；没完成的要负责人不是自己，已结束的也在", () => {
    const ids = rows.filter(isSentByMe).map((row) => row.id);
    expect(ids).toContain("run");
    expect(ids).toContain("e");
    expect(ids).not.toContain("me");
    expect(ids).not.toContain("ext");
    expect(ids).not.toContain("in-1");
    expect(groupRows(rows, "sent").map((group) => group.key)).not.toContain("intake");
  });

  it("我派出去的：已结束的派出任务落在最后的已完成组，计数不含它；别人派发的已结束任务不出现", () => {
    const sentEnded = issueRecord({
      id: "se",
      status: "ended",
      phase: "ended",
      endedAt: 6,
      assigneeKind: "self",
    });
    const otherEnded = issueRecord({
      id: "oe",
      status: "ended",
      phase: "ended",
      endedAt: 7,
      dispatchedBySelf: false,
    });
    const sentRows = buildRows([], [RUNNING, sentEnded, otherEnded]);
    const groups = groupRows(sentRows, "sent");
    expect(groups.at(-1)!.key).toBe("done");
    expect(groups.at(-1)!.rows.map((row) => row.id)).toEqual(["se"]);
    expect(groups.flatMap((group) => group.rows).map((row) => row.id)).not.toContain("oe");
    expect(viewCounts(sentRows, 0).sent).toBe(1);
  });

  it("我派出去的按派发人：本人接入后交给 Agent 的外部任务算，自动接入的不算", () => {
    const sent = buildRows([], [HANDED_OFF, AUTO_ACCEPTED, RUNNING])
      .filter(isSentByMe)
      .map((row) => row.id);
    expect(sent).toEqual(["ho", "run"]);
    const manualNotDispatched = issueRow(issueRecord({ id: "m", dispatchedBySelf: false }));
    expect(isSentByMe(manualNotDispatched)).toBe(false);
  });

  it("已完成只有最后一组", () => {
    const groups = groupRows(rows, "done");
    expect(groups).toHaveLength(1);
    expect(groups[0]!.rows.map((row) => row.id)).toEqual(["e"]);
  });

  it("空组不画，总览的待接入例外", () => {
    const empty = groupRows([], "overview");
    expect(shownGroups(empty, "overview").map((group) => group.key)).toEqual(["intake"]);
    expect(viewIsEmpty(empty)).toBe(true);
    expect(shownGroups(groupRows([], "sent"), "sent")).toEqual([]);
  });

  it("总览件数 = 待接入 pendingCount + 前五组任务，和标题栏 todoCount 同一个数", () => {
    const counts = viewCounts(rows, 1);
    const needsMeIssues = quickGroups([], ALL)
      .filter((group) => group.id !== "intake")
      .reduce((sum, group) => sum + group.total, 0);
    expect(counts.overview).toBe(todoCount(1, needsMeIssues));
    expect(counts.done).toBe(1);
    expect(counts.sent).toBe(
      rows.filter((row) => isSentByMe(row) && row.groupKey !== "done").length,
    );
  });

  it("待接入组计数不数折叠的外部单（Q332），行仍在组里", () => {
    const intake = groupRows(buildRows([PENDING, quietIntakeItem()], []), "overview")[0]!;
    expect(intake.key).toBe("intake");
    expect(intake.rows.map((row) => row.id)).toEqual(["in-1", "in-quiet"]);
    expect(intake.count).toBe(1);
  });

  it("↑↓ 顺序只含任务行，按组顺序", () => {
    const order = issueOrder(groupRows(rows, "overview"));
    expect(order[0]).toBe("a");
    expect(order).not.toContain("in-1");
    expect(order).not.toContain("e");
  });

  it("已完成的任务落到已完成视图，其余回总览", () => {
    expect(viewOfIssue(ENDED)).toBe("done");
    expect(viewOfIssue(RUNNING)).toBe("overview");
    expect(viewOfIssue(undefined)).toBe("overview");
  });
});
