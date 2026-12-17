import { describe, expect, it } from "vitest";
import { agentIntakeItem, intakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { ISSUE_TYPE_OPTIONS } from "./columnConstants";
import { intakeRow, issueRow } from "./groupRows";
import { issueTypeFromValue, issueTypeOf, rowAssigneeOf, rowHintOf } from "./rowColumns";

describe("issueTypeOf", () => {
  it("读记录上的 type；没有就是 null，不按来源推导", () => {
    expect(issueTypeOf(issueRow(issueRecord({ source: "github", type: null })))).toBeNull();
    expect(issueTypeOf(issueRow(issueRecord({ type: "finance" })))).toBe("finance");
    expect(issueTypeOf(intakeRow(intakeItem({ type: null })))).toBeNull();
    expect(issueTypeOf(intakeRow(intakeItem({ type: "meeting" })))).toBe("meeting");
  });

  it("下拉值只认五类，空串和未知值为 null", () => {
    expect(issueTypeFromValue("code")).toBe("code");
    expect(issueTypeFromValue("")).toBeNull();
    expect(issueTypeFromValue("bug")).toBeNull();
  });

  it("下拉里的五类与宿主枚举同序", () => {
    expect(ISSUE_TYPE_OPTIONS).toEqual(["office", "meeting", "research", "code", "finance"]);
  });
});

describe("rowAssigneeOf", () => {
  it("本人负责 → 自己；Agent 负责 → 负责对话", () => {
    const self = issueRecord({ assigneeKind: "self", assigneeThreadId: null });
    expect(rowAssigneeOf(issueRow(self))).toEqual({ kind: "self" });
    expect(rowAssigneeOf(issueRow(issueRecord()))).toEqual({
      kind: "thread",
      threadId: "thread-exec",
    });
  });

  it("Agent 负责却没有对话：按来源兜底", () => {
    const orphan = issueRecord({ assigneeThreadId: null, source: "github" });
    expect(rowAssigneeOf(issueRow(orphan))).toEqual({
      kind: "label",
      key: "issues.list.source.github",
    });
    const unknown = issueRecord({ assigneeThreadId: null, source: "other" as never });
    expect(rowAssigneeOf(issueRow(unknown))).toEqual({
      kind: "label",
      key: "issues.list.assignee.agent",
    });
  });

  it("同事负责 → 同事的名字；没带出名字时写「同事」", () => {
    const base = { ...issueRecord(), assigneeKind: "colleague", assigneeThreadId: null };
    const named = { ...base, colleague: { shareUuid: "s-1", assigneeDisplay: " 王五 " } };
    expect(rowAssigneeOf(issueRow(named as unknown as ReturnType<typeof issueRecord>))).toEqual({
      kind: "colleague",
      name: "王五",
    });
    const nameless = { ...base, colleague: null };
    expect(rowAssigneeOf(issueRow(nameless as unknown as ReturnType<typeof issueRecord>))).toEqual({
      kind: "label",
      key: "issues.list.assignee.colleague",
    });
  });

  it("待接入：外部来源未指派；Agent 来源按建议的负责人", () => {
    expect(rowAssigneeOf(intakeRow(intakeItem()))).toEqual({ kind: "none" });
    expect(rowAssigneeOf(intakeRow(agentIntakeItem()))).toEqual({
      kind: "thread",
      threadId: "t-peer",
    });
    const base = agentIntakeItem().agent;
    if (!base) throw new Error("fixture");
    const fresh = agentIntakeItem({
      agent: { ...base, assignee: "newThread", assigneeThreadId: null },
    });
    expect(rowAssigneeOf(intakeRow(fresh))).toEqual({ kind: "newThread" });
    const mine = agentIntakeItem({ agent: { ...base, assignee: "self", assigneeThreadId: null } });
    expect(rowAssigneeOf(intakeRow(mine))).toEqual({ kind: "self" });
  });
});

describe("rowHintOf", () => {
  it("等回答显示问题原文，越档显示越档说明", () => {
    const asked = issueRecord({ status: "awaiting_answer", question: "用哪个分支？" });
    expect(rowHintOf(issueRow(asked))).toEqual({ text: "用哪个分支？" });
    const escalated = issueRecord({
      status: "awaiting_review",
      escalationTier: "push_pr",
      escalationDetail: "要推送 PR",
    });
    expect(rowHintOf(issueRow(escalated))).toEqual({ text: "要推送 PR" });
  });

  it("其余任务用状态说明，已结束用结局", () => {
    expect(rowHintOf(issueRow(issueRecord()))).toEqual({ key: "issues.statusHint.running" });
    const ended = issueRecord({ status: "ended", phase: "ended", outcome: "completed" });
    expect(rowHintOf(issueRow(ended))).toEqual({ key: "issues.outcome.completed" });
  });

  it("待接入：研判范围 / 研判状态 / Agent 说明；已处理的不提示", () => {
    expect(rowHintOf(intakeRow(intakeItem()))).toEqual({ text: "前端登录页" });
    expect(rowHintOf(intakeRow(intakeItem({ judgeState: "failed" })))).toEqual({
      key: "issues.intake.judge.failed",
    });
    expect(rowHintOf(intakeRow(intakeItem({ suggestedScope: null })))).toEqual({
      key: "issues.intake.suggestion.accept",
    });
    expect(rowHintOf(intakeRow(agentIntakeItem()))).toEqual({ text: "登录失败分支没覆盖" });
    expect(rowHintOf(intakeRow(intakeItem({ state: "accepted" })))).toBeNull();
  });
});
