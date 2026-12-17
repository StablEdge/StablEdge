/**
 * Q-137：同事派来、还在途的任务不给本机的「结束任务」「完成」（只关本机、对方不知道），做完走「交回」。
 * B7：状态下面那句说明跟着派任务状态走，和右栏的状态标签同一口径。
 */
import { describe, expect, it } from "vitest";
import { issueActions } from "../issueLogic";
import { issueRecord } from "../issueTestFixtures";
import { overdueDays } from "../issueTime";
import { issueRow } from "../list/groupRows";
import { canComplete, rowActionsOf } from "../list/rowActions";
import { rowHintOf } from "../list/rowColumns";
import { SENT_HINT_PREFIX } from "./assignerStatus";
import { isReceivedInTransit } from "./inProgress";
import { assignedOutIssue, receivedIssue } from "./receivedTestFixtures";
import {
  ISSUE_STATUS_HINT_PREFIX,
  issueStatusHintKey,
  RECEIVED_STATUS_HINT_PREFIX,
} from "./statusHint";
import { IN_TRANSIT_STATUSES } from "./taskActionConstants";

const STARTED = 1_700_000_000_000;
const DAY_MS = 86_400_000;

describe("isReceivedInTransit", () => {
  it("已接受 / 被打回 / 已交回等验收算在途，开始没开始都算", () => {
    expect(IN_TRANSIT_STATUSES).toEqual(["accepted", "returned", "submitted"]);
    for (const status of IN_TRANSIT_STATUSES) {
      expect(isReceivedInTransit(receivedIssue(status))).toBe(true);
    }
    expect(isReceivedInTransit(receivedIssue("accepted", STARTED))).toBe(true);
  });

  it("交给了 Agent 的也算在途：Agent 做完仍由我交回", () => {
    const handed = receivedIssue("accepted", null, {
      assigneeKind: "agent",
      assigneeThreadId: "t-9",
      status: "running",
    });
    expect(isReceivedInTransit(handed)).toBe(true);
  });

  it("对方已取消 / 撤回 / 已通过 / 已失效、本机已结束、不是派给我的都不算", () => {
    for (const status of ["cancelled", "revoked", "approved", "gone", "declined", "pending"]) {
      expect(isReceivedInTransit(receivedIssue(status))).toBe(false);
    }
    const ended = receivedIssue("accepted", null, { status: "ended", phase: "ended" });
    expect(isReceivedInTransit(ended)).toBe(false);
    expect(isReceivedInTransit(assignedOutIssue("accepted"))).toBe(false);
    expect(isReceivedInTransit(issueRecord({ assigneeKind: "self" }))).toBe(false);
  });
});

describe("在途的同事任务不给「结束任务」「完成」", () => {
  it("详情不给 close，列表不给「完成」", () => {
    for (const status of IN_TRANSIT_STATUSES) {
      const issue = receivedIssue(status);
      expect(issueActions(issue).close).toBe(false);
      expect(canComplete(issue)).toBe(false);
      expect(rowActionsOf(issueRow(issue))).not.toContain("complete");
    }
  });

  it("交给了 Agent 的：不给 close，回复和停止照旧", () => {
    const handed = receivedIssue("accepted", null, {
      assigneeKind: "agent",
      assigneeThreadId: "t-9",
      status: "running",
    });
    const actions = issueActions(handed);
    expect(actions.close).toBe(false);
    expect(actions.reply).toBe(true);
    expect(actions.stop).toBe(true);
  });

  it("对方已取消的、普通任务、我派给同事的照旧能结束", () => {
    const cancelled = receivedIssue("cancelled");
    expect(issueActions(cancelled).close).toBe(true);
    expect(canComplete(cancelled)).toBe(true);
    const mine = issueRecord({ assigneeKind: "self", assigneeThreadId: null, status: "idle" });
    expect(issueActions(mine).close).toBe(true);
    expect(canComplete(mine)).toBe(true);
    expect(issueActions(issueRecord()).close).toBe(true);
    expect(issueActions(assignedOutIssue("accepted")).close).toBe(true);
  });

  it("已结束的本机任务照旧只给恢复", () => {
    const ended = receivedIssue("approved", null, { status: "ended", phase: "ended" });
    expect(issueActions(ended).close).toBe(false);
    expect(issueActions(ended).resume).toBe(true);
  });
});

describe("issueStatusHintKey", () => {
  const received = (suffix: string) => `${RECEIVED_STATUS_HINT_PREFIX}${suffix}`;

  it("同事派给我、我本人负责：跟着派任务状态说，不再是「没有在执行，等你安排」", () => {
    expect(issueStatusHintKey(receivedIssue("accepted"))).toBe(received("accepted"));
    expect(issueStatusHintKey(receivedIssue("accepted", STARTED))).toBe(received("inProgress"));
    expect(issueStatusHintKey(receivedIssue("returned"))).toBe(received("returned"));
    expect(issueStatusHintKey(receivedIssue("returned", STARTED))).toBe(received("inProgress"));
    expect(issueStatusHintKey(receivedIssue("submitted"))).toBe(received("submitted"));
  });

  it("对方那边已结束（取消 / 撤回 / 失效 / 已通过）、本机还开着：统一一句", () => {
    for (const status of ["cancelled", "revoked", "gone", "approved"]) {
      expect(issueStatusHintKey(receivedIssue(status))).toBe(received("closed"));
    }
  });

  it("交给了 Agent、本机已结束、普通任务：照旧按宿主状态", () => {
    const handed = receivedIssue("accepted", null, {
      assigneeKind: "agent",
      assigneeThreadId: "t-9",
      status: "running",
    });
    expect(issueStatusHintKey(handed)).toBe(`${ISSUE_STATUS_HINT_PREFIX}running`);
    const ended = receivedIssue("approved", null, { status: "ended", phase: "ended" });
    expect(issueStatusHintKey(ended)).toBe(`${ISSUE_STATUS_HINT_PREFIX}ended`);
    expect(issueStatusHintKey(issueRecord())).toBe(`${ISSUE_STATUS_HINT_PREFIX}running`);
  });

  it("我派出去的：按派任务状态说（用户 11-16 定），不再照宿主的「空闲」", () => {
    expect(issueStatusHintKey(assignedOutIssue("accepted"))).toBe(`${SENT_HINT_PREFIX}accepted`);
  });

  it("列表行的提示用同一个 key", () => {
    expect(rowHintOf(issueRow(receivedIssue("accepted", STARTED)))).toEqual({
      key: received("inProgress"),
    });
    expect(rowHintOf(issueRow(issueRecord()))).toEqual({
      key: `${ISSUE_STATUS_HINT_PREFIX}running`,
    });
  });
});

describe("overdueDays", () => {
  const NOW = new Date(2026, 10, 13, 15, 0).getTime();

  it("没结束、过了截止日：逾期几天", () => {
    expect(overdueDays(NOW - 6 * DAY_MS, false, NOW)).toBe(6);
    expect(overdueDays(NOW - DAY_MS, false, NOW)).toBe(1);
  });

  it("今天截止、还没到、没设截止、已结束都不算逾期", () => {
    expect(overdueDays(NOW, false, NOW)).toBeNull();
    expect(overdueDays(NOW + DAY_MS, false, NOW)).toBeNull();
    expect(overdueDays(null, false, NOW)).toBeNull();
    expect(overdueDays(NOW - 6 * DAY_MS, true, NOW)).toBeNull();
  });
});
