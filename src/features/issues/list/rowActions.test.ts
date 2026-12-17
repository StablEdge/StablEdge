import { describe, expect, it } from "vitest";
import { receivedIssue } from "../colleague/receivedTestFixtures";
import { intakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { intakeRow, issueRow } from "./groupRows";
import {
  assigneeValueOf,
  canComplete,
  opensDetail,
  rowActionLabelKey,
  rowActionsOf,
  rowEditable,
} from "./rowActions";

describe("rowActionsOf（v3 第二节悬停操作）", () => {
  it("待处理的待接入给接入 / 拒绝，已处理的不给", () => {
    expect(rowActionsOf(intakeRow(intakeItem()))).toEqual(["accept", "reject"]);
    expect(rowActionsOf(intakeRow(intakeItem({ state: "accepted" })))).toEqual([]);
  });

  it("等你回答 / 批准 / 没送到 / 验收各给自己的操作", () => {
    expect(rowActionsOf(issueRow(issueRecord({ status: "awaiting_answer" })))).toEqual(["answer"]);
    expect(rowActionsOf(issueRow(issueRecord({ status: "stuck" })))).toEqual(["answer"]);
    expect(
      rowActionsOf(issueRow(issueRecord({ status: "awaiting_review", escalationTier: "push_pr" }))),
    ).toEqual(["approve", "deny"]);
    expect(rowActionsOf(issueRow(issueRecord({ status: "delivery_failed" })))).toEqual(["retry"]);
    expect(rowActionsOf(issueRow(issueRecord({ status: "awaiting_review" })))).toEqual(["review"]);
    expect(rowActionsOf(issueRow(issueRecord({ status: "running" })))).toEqual([]);
  });

  it("待检查（同事派来、Agent 已交付、还没交回）给「检查」，点了打开详情", () => {
    const row = issueRow(
      receivedIssue("accepted", null, {
        assigneeKind: "agent",
        assigneeThreadId: "t-9",
        status: "awaiting_review",
      }),
    );
    expect(row.groupKey).toBe("check");
    expect(rowActionsOf(row)).toEqual(["check"]);
    expect(opensDetail("check")).toBe(true);
    expect(rowActionLabelKey(row, "check")).toBe("issues.list.action.check");
  });

  // 原断言：已完成的本人任务一个操作都不给（[]）；Q175 D2 补项 b 放开本人任务恢复，改为只给「恢复」。
  it("本人负责的未结束任务另给「完成」，已完成的只给「恢复」", () => {
    const mine = issueRecord({ status: "idle", assigneeKind: "self", assigneeThreadId: null });
    expect(canComplete(mine)).toBe(true);
    expect(rowActionsOf(issueRow(mine))).toEqual(["complete"]);
    expect(canComplete(issueRecord({ status: "idle" }))).toBe(false);
    const ended = issueRecord({ status: "ended", phase: "ended", assigneeKind: "self" });
    expect(rowActionsOf(issueRow(ended))).toEqual(["resume"]);
  });

  it("已完成且没被停止的给「恢复」（本人与 Agent 任务都给），就地执行", () => {
    const ended = { status: "ended", phase: "ended" } as const;
    const mine = issueRecord({ ...ended, assigneeKind: "self", assigneeThreadId: null });
    expect(rowActionsOf(issueRow(mine))).toEqual(["resume"]);
    expect(rowActionsOf(issueRow(issueRecord(ended)))).toEqual(["resume"]);
    expect(rowActionsOf(issueRow(issueRecord({ ...ended, stopped: true })))).toEqual([]);
    expect(opensDetail("resume")).toBe(false);
  });

  it("要看内容或要填字的打开详情，其余就地执行", () => {
    expect(
      ["accept", "reject", "answer", "approve", "review"].every((a) => opensDetail(a as never)),
    ).toBe(true);
    expect(opensDetail("deny")).toBe(false);
    expect(opensDetail("retry")).toBe(false);
    expect(opensDetail("complete")).toBe(false);
  });

  it("按钮文案键：外部待接入和任务都按操作名取列表自己的（待接受的派任务见 pendingOffers.test）", () => {
    expect(rowActionLabelKey(intakeRow(intakeItem()), "accept")).toBe("issues.list.action.accept");
    expect(rowActionLabelKey(intakeRow(intakeItem()), "reject")).toBe("issues.list.action.reject");
    const review = issueRow(issueRecord({ status: "awaiting_review" }));
    expect(rowActionLabelKey(review, "review")).toBe("issues.list.action.review");
  });

  it("负责人插槽的值与可编辑范围", () => {
    expect(assigneeValueOf(issueRecord())).toEqual({
      assignee: "existingThread",
      assigneeThread: "thread-exec",
      reviewer: "human",
      reviewerThread: "",
    });
    expect(
      assigneeValueOf(issueRecord({ assigneeKind: "self", assigneeThreadId: null })).assignee,
    ).toBe("self");
    expect(rowEditable(issueRow(issueRecord()))).toBe(true);
    expect(rowEditable(intakeRow(intakeItem()))).toBe(false);
    expect(rowEditable(issueRow(issueRecord({ status: "ended", phase: "ended" })))).toBe(false);
  });

  it("同事负责时插槽值带同事，不显示成选择会话", () => {
    const colleague = {
      ...issueRecord({ assigneeThreadId: null }),
      assigneeKind: "colleague",
      colleague: { shareUuid: "s-1", assigneeUserUuid: "u-2", assigneeDisplay: "Bob" },
    } as unknown as ReturnType<typeof issueRecord>;
    expect(assigneeValueOf(colleague)).toMatchObject({
      assignee: "self",
      colleague: { userUuid: "u-2", display: "Bob" },
    });
  });
});
