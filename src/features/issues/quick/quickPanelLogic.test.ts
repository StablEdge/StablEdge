import { describe, expect, it } from "vitest";
import { receivedIssue } from "../colleague/receivedTestFixtures";
import { intakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import {
  isOverdue,
  quickCountUrgent,
  quickActionKey,
  quickGroupOf,
  quickGroups,
  quickPanelPhase,
} from "./quickPanelLogic";

/** 同事派给我、交给 Agent 做、Agent 已交付、我还没交回。 */
function toCheck(id: string) {
  return receivedIssue("accepted", null, {
    id,
    assigneeKind: "agent",
    assigneeThreadId: "t-9",
    status: "awaiting_review",
  });
}

describe("快捷面板分组", () => {
  it("任务按状态落到四类，越档待批与普通待验收分开，非要我处理的不进面板", () => {
    expect(quickGroupOf(issueRecord({ status: "delivery_failed" }))).toBe("failed");
    expect(quickGroupOf(issueRecord({ status: "awaiting_answer" }))).toBe("answer");
    expect(quickGroupOf(issueRecord({ status: "stuck" }))).toBe("answer");
    expect(quickGroupOf(issueRecord({ status: "awaiting_review" }))).toBe("review");
    expect(
      quickGroupOf(issueRecord({ status: "awaiting_review", escalationTier: "push_pr" })),
    ).toBe("approve");
    expect(quickGroupOf(issueRecord({ status: "running" }))).toBeNull();
    expect(quickGroupOf(issueRecord({ status: "ended" }))).toBeNull();
  });

  it("固定顺序、空类不出现、每类最多 limit 条但总数照记", () => {
    const intake = [
      intakeItem({ id: "a" }),
      intakeItem({ id: "b", state: "accepted" }),
      intakeItem({ id: "c" }),
    ];
    const issues = [
      issueRecord({ id: "r1", status: "awaiting_review", priority: 1 }),
      issueRecord({ id: "r2", status: "awaiting_review", priority: 3 }),
      issueRecord({ id: "r3", status: "awaiting_review", priority: 2 }),
      issueRecord({ id: "r4", status: "awaiting_review", priority: 0 }),
      issueRecord({ id: "f1", status: "delivery_failed" }),
      issueRecord({ id: "x", status: "running" }),
    ];
    const groups = quickGroups(intake, issues, 3);
    expect(groups.map((g) => g.id)).toEqual(["intake", "failed", "review"]);
    expect(groups[0]?.total).toBe(2);
    const review = groups[2];
    expect(review?.total).toBe(4);
    expect(review?.rows.map((row) => (row.kind === "issue" ? row.issue.id : ""))).toEqual([
      "r2",
      "r3",
      "r1",
    ]);
  });

  it("同事派来、Agent 已交付还没交回的单列「待检查」，排在「待验收」前面", () => {
    expect(quickGroupOf(toCheck("c1"))).toBe("check");
    const issues = [issueRecord({ id: "r1", status: "awaiting_review" }), toCheck("c1")];
    const groups = quickGroups([], issues);
    expect(groups.map((g) => g.id)).toEqual(["check", "review"]);
    expect(groups.map((g) => g.total)).toEqual([1, 1]);
  });

  it("「待检查」的行内按钮是「检查」", () => {
    const row = { kind: "issue", issue: toCheck("c1") } as const;
    expect(quickActionKey("check", row)).toBe("issues.quick.action.check");
    expect(quickActionKey("review", row)).toBe("issues.quick.action.review");
  });

  it("状态：有数据就展示；没数据时失败优先于加载中；都读到了才算空", () => {
    expect(quickPanelPhase({ loaded: false, hasError: false, groupCount: 0 })).toBe("loading");
    expect(quickPanelPhase({ loaded: true, hasError: true, groupCount: 0 })).toBe("error");
    expect(quickPanelPhase({ loaded: true, hasError: false, groupCount: 0 })).toBe("empty");
    expect(quickPanelPhase({ loaded: true, hasError: true, groupCount: 2 })).toBe("ready");
  });
});

describe("面板件数的强调色（Q336）", () => {
  const NOW = new Date(2026, 10, 5, 12, 0).getTime();
  const YESTERDAY = new Date(2026, 10, 4, 23, 0).getTime();
  const TODAY_EARLY = new Date(2026, 10, 5, 0, 30).getTime();

  it("截止日早于今天才算逾期，今天内、没有截止都不算", () => {
    expect(isOverdue(YESTERDAY, NOW)).toBe(true);
    expect(isOverdue(TODAY_EARLY, NOW)).toBe(false);
    expect(isOverdue(null, NOW)).toBe(false);
  });

  it("有等你批准、或要我处理的任务已逾期时强调；否则中性", () => {
    const review = issueRecord({ id: "r", status: "awaiting_review" });
    const overdue = issueRecord({ id: "o", status: "delivery_failed", dueAt: YESTERDAY });
    const overdueRunning = issueRecord({ id: "x", status: "running", dueAt: YESTERDAY });
    const approve = issueRecord({ id: "a", status: "awaiting_review", escalationTier: "push_pr" });
    const urgent = (issues: ReturnType<typeof issueRecord>[]) =>
      quickCountUrgent(quickGroups([], issues), issues, NOW);
    expect(urgent([review])).toBe(false);
    expect(urgent([review, overdueRunning])).toBe(false);
    expect(urgent([review, overdue])).toBe(true);
    expect(urgent([approve])).toBe(true);
  });
});
