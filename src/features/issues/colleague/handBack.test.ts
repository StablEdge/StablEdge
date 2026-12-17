/**
 * Q-161：同事派来、交给 Agent 做的任务「交回即认可」。
 * - Agent 交付后（宿主「待验收」）、我还没交回：归「待检查」（v13 从「待验收」拆出），不给本机的
 *   「验收通过」（它只结束本机任务、对方不知道），只留「打回」给 Agent；
 * - 我交回之后：不再算「要我处理」，归「进行中」，不出验收按钮，说明是「等对方验收」；角标由宿主收件箱计数排除
 *   这一条（宿主 2a3668ff8），前端不再扣减；
 * - 对方打回后（returned）宿主状态不变，自然回到「待检查」。
 */
import { describe, expect, it } from "vitest";
import type { IssueRecord } from "../../../generated/commands";
import { issueActions } from "../issueLogic";
import { issueRecord } from "../issueTestFixtures";
import { issueGroupKey } from "../list/groupRows";
import { quickCountUrgent, quickGroupOf, quickGroups } from "../quick/quickPanelLogic";
import { isHandedBackDelivery, isReceivedAwaitingCheck, issueStatusView } from "./inProgress";
import { assignedOutIssue, receivedIssue } from "./receivedTestFixtures";
import {
  ISSUE_STATUS_HINT_PREFIX,
  issueStatusHintKey,
  RECEIVED_STATUS_HINT_PREFIX,
} from "./statusHint";
import { STATUS_LABEL_KEY } from "./statusLabels";
import { COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

const NOW = new Date(2026, 10, 14, 12, 0).getTime();
const YESTERDAY = new Date(2026, 10, 13, 23, 0).getTime();
const HOST_REVIEW_HINT = `${ISSUE_STATUS_HINT_PREFIX}awaiting_review`;
const received = (suffix: string) => `${RECEIVED_STATUS_HINT_PREFIX}${suffix}`;

/** 同事派给我、交给 Agent 做，Agent 已交付（宿主「待验收」）。 */
function delivered(taskStatus: string, overrides: Partial<IssueRecord> = {}): IssueRecord {
  return receivedIssue(taskStatus, null, {
    assigneeKind: "agent",
    assigneeThreadId: "t-9",
    status: "awaiting_review",
    ...overrides,
  });
}

describe("Agent 已交付的派任务：还没交回 / 已交回", () => {
  it("已接受、被打回：等我检查后交回；已交回：等对方验收", () => {
    for (const status of ["accepted", "returned"]) {
      expect(isReceivedAwaitingCheck(delivered(status))).toBe(true);
      expect(isHandedBackDelivery(delivered(status))).toBe(false);
    }
    expect(isReceivedAwaitingCheck(delivered("submitted"))).toBe(false);
    expect(isHandedBackDelivery(delivered("submitted"))).toBe(true);
  });

  it("越档待批、Agent 还在跑、本机已结束：两样都不算", () => {
    const cases = [
      delivered("accepted", { escalationTier: "push_pr" }),
      delivered("submitted", { escalationTier: "push_pr" }),
      delivered("accepted", { status: "running" }),
      delivered("submitted", { status: "running" }),
      delivered("submitted", { status: "ended", phase: "ended" }),
    ];
    for (const issue of cases) {
      expect(isReceivedAwaitingCheck(issue)).toBe(false);
      expect(isHandedBackDelivery(issue)).toBe(false);
    }
  });

  it("我本人负责的、普通任务、我派给同事的、对方已取消的：两样都不算", () => {
    const cases = [
      receivedIssue("accepted"),
      receivedIssue("submitted"),
      issueRecord({ status: "awaiting_review" }),
      assignedOutIssue("submitted"),
      delivered("cancelled"),
    ];
    for (const issue of cases) {
      expect(isReceivedAwaitingCheck(issue)).toBe(false);
      expect(isHandedBackDelivery(issue)).toBe(false);
    }
  });
});

describe("归组：交回之后不再算「要我处理」", () => {
  it("还没交回：在「待检查」", () => {
    expect(quickGroupOf(delivered("accepted"))).toBe("check");
    expect(issueGroupKey(delivered("accepted"))).toBe("check");
  });

  it("普通任务、对方已取消的派任务：Agent 交付后仍在「待验收」", () => {
    expect(quickGroupOf(issueRecord({ status: "awaiting_review" }))).toBe("review");
    expect(quickGroupOf(delivered("cancelled"))).toBe("review");
    expect(issueGroupKey(delivered("cancelled"))).toBe("review");
  });

  it("已交回：不进快捷面板，列表归「进行中」", () => {
    const issue = delivered("submitted");
    expect(quickGroupOf(issue)).toBeNull();
    expect(issueGroupKey(issue)).toBe("doing");
    expect(quickGroups([], [issue])).toHaveLength(0);
  });

  it("已交回但还有越档动作待批：仍归「等你批准」", () => {
    const issue = delivered("submitted", { escalationTier: "push_pr" });
    expect(quickGroupOf(issue)).toBe("approve");
    expect(issueGroupKey(issue)).toBe("approve");
  });

  it("对方打回之后：回到「待检查」", () => {
    expect(quickGroupOf(delivered("returned"))).toBe("check");
  });

  it("已交回的逾期了也不让待办按钮变强调色；还没交回的照旧", () => {
    const urgent = (issue: IssueRecord) => quickCountUrgent(quickGroups([], [issue]), [issue], NOW);
    expect(urgent(delivered("submitted", { dueAt: YESTERDAY }))).toBe(false);
    expect(urgent(delivered("accepted", { dueAt: YESTERDAY }))).toBe(true);
  });
});

describe("按钮：在途的派任务不给「验收通过」", () => {
  it("还没交回：只能打回给 Agent，不能验收通过，也不能结束任务", () => {
    for (const status of ["accepted", "returned"]) {
      const actions = issueActions(delivered(status));
      expect(actions.review).toBe(true);
      expect(actions.reviewAccept).toBe(false);
      expect(actions.close).toBe(false);
    }
  });

  it("已交回：验收通过、打回都不给，回复和停止照旧", () => {
    const actions = issueActions(delivered("submitted"));
    expect(actions.review).toBe(false);
    expect(actions.reviewAccept).toBe(false);
    expect(actions.reply).toBe(true);
    expect(actions.stop).toBe(true);
  });

  it("普通任务、对方已取消的派任务：照旧能验收通过", () => {
    const mine = issueActions(issueRecord({ status: "awaiting_review" }));
    expect(mine.review).toBe(true);
    expect(mine.reviewAccept).toBe(true);
    const cancelled = issueActions(delivered("cancelled"));
    expect(cancelled.review).toBe(true);
    expect(cancelled.reviewAccept).toBe(true);
  });

  it("越档待批时两样都不给（走批准 / 拒绝）", () => {
    const actions = issueActions(delivered("accepted", { escalationTier: "push_pr" }));
    expect(actions.review).toBe(false);
    expect(actions.reviewAccept).toBe(false);
    expect(actions.escalation).toBe(true);
  });
});

describe("状态说明与标签", () => {
  it("还没交回：说明是「检查后交回」，标签是「待检查」", () => {
    for (const status of ["accepted", "returned"]) {
      expect(issueStatusHintKey(delivered(status))).toBe(received("check"));
      expect(issueStatusView(delivered(status)).labelKey).toBe(STATUS_LABEL_KEY.awaitingCheck);
    }
    expect(issueStatusView(delivered("accepted")).glyph).toBe("awaiting_review");
  });

  it("已交回：说明是「已交回，等对方验收」，标签是「待对方验收」", () => {
    const issue = delivered("submitted");
    expect(issueStatusHintKey(issue)).toBe(received(COLLEAGUE_TASK_STATUS.submitted));
    expect(issueStatusView(issue).labelKey).toBe(STATUS_LABEL_KEY.awaitingPeer);
  });

  it("越档待批的标签仍是宿主的「等我审」", () => {
    const escalated = delivered("accepted", { escalationTier: "push_pr" });
    expect(issueStatusView(escalated).labelKey).toBe("issues.status.awaiting_review");
  });

  it("对方已取消、Agent 已交付：标签是「待验收」，与归组 review 一致", () => {
    const issue = delivered("cancelled");
    expect(quickGroupOf(issue)).toBe("review");
    expect(issueStatusView(issue)).toEqual({
      glyph: "awaiting_review",
      labelKey: STATUS_LABEL_KEY.toReview,
    });
  });

  it("派任务已不在途（已通过 / 已拒绝 / 已失效 / 已撤回）、Agent 已交付：都是「待验收」", () => {
    for (const status of ["approved", "declined", "gone", "revoked"]) {
      expect(quickGroupOf(delivered(status))).toBe("review");
      expect(issueStatusView(delivered(status)).labelKey).toBe(STATUS_LABEL_KEY.toReview);
    }
  });

  it("越档待批、对方已取消：照旧按宿主状态说", () => {
    expect(issueStatusHintKey(delivered("accepted", { escalationTier: "push_pr" }))).toBe(
      HOST_REVIEW_HINT,
    );
    expect(issueStatusHintKey(delivered("submitted", { escalationTier: "push_pr" }))).toBe(
      HOST_REVIEW_HINT,
    );
    expect(issueStatusHintKey(delivered("cancelled"))).toBe(HOST_REVIEW_HINT);
  });
});
