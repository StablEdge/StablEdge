import { describe, expect, it } from "vitest";
import { issueRecord } from "../issueTestFixtures";
import { TASK_LINKS_MAX } from "./constants";
import { colleagueInfoOf, isColleagueAssignee, isOutboundUrlLink } from "./kindGuards";
import { PICKER_GROUPS } from "../assignee/constants";
import { toDueWire } from "../assignee/dueWire";
import {
  colleagueReassignInput,
  reassignInputOf,
  rowAssigneeGroups,
  rowReassignInput,
} from "./reassignInput";

describe("reassignInputOf", () => {
  it("改回自己只带 kind", () => {
    expect(
      reassignInputOf({
        assignee: "self",
        assigneeThread: "",
        reviewer: "human",
        reviewerThread: "",
      }),
    ).toEqual({ kind: "self" });
  });

  it("改给已有对话带对话 id，新开对话不带", () => {
    const base = { reviewer: "human" as const, reviewerThread: "" };
    expect(
      reassignInputOf({ ...base, assignee: "existingThread", assigneeThread: "t-1" }),
    ).toMatchObject({ kind: "agent", assigneeThreadId: "t-1", reviewerKind: "human" });
    expect(
      reassignInputOf({ ...base, assignee: "newThread", assigneeThread: "" }).assigneeThreadId,
    ).toBeNull();
  });

  it("Agent 验收时带验收对话", () => {
    expect(
      reassignInputOf({
        assignee: "existingThread",
        assigneeThread: "t-1",
        reviewer: "agent",
        reviewerThread: "t-2",
      }).reviewerThreadId,
    ).toBe("t-2");
  });

  it("新对话带上面板里选的工作区与模型（含明确选了「不归入 / 默认」的 null）", () => {
    const base = { reviewer: "human" as const, reviewerThread: "", assigneeThread: "" };
    expect(
      reassignInputOf({ ...base, assignee: "newThread", workspaceUuid: "ws-1", modelKey: "m-1" }),
    ).toMatchObject({ kind: "agent", workspaceUuid: "ws-1", modelKey: "m-1" });
    expect(
      reassignInputOf({ ...base, assignee: "newThread", workspaceUuid: null, modelKey: null }),
    ).toMatchObject({ workspaceUuid: null, modelKey: null });
  });

  it("没经过面板选的新对话、已有对话都不带工作区与模型", () => {
    const base = { reviewer: "human" as const, reviewerThread: "" };
    const fresh = reassignInputOf({ ...base, assignee: "newThread", assigneeThread: "" });
    expect(fresh).not.toHaveProperty("workspaceUuid");
    expect(fresh).not.toHaveProperty("modelKey");
    const existing = reassignInputOf({
      ...base,
      assignee: "existingThread",
      assigneeThread: "t-1",
      workspaceUuid: "ws-1",
      modelKey: "m-1",
    });
    expect(existing).not.toHaveProperty("workspaceUuid");
    expect(existing).not.toHaveProperty("modelKey");
  });

  it("派给同事透传 dueWire 与附言", () => {
    expect(
      colleagueReassignInput({
        userUuid: "u-2",
        display: "Bob",
        dueWire: "2026-11-06T18:00:00+08:00",
        note: "麻烦看下",
      }),
    ).toEqual({
      kind: "colleague",
      colleagueUserUuid: "u-2",
      colleagueDisplay: "Bob",
      dueWire: "2026-11-06T18:00:00+08:00",
      note: "麻烦看下",
    });
  });
});

describe("rowReassignInput / rowAssigneeGroups", () => {
  const value = {
    assignee: "self" as const,
    assigneeThread: "",
    reviewer: "human" as const,
    reviewerThread: "",
  };

  it("没选同事时同 reassignInputOf", () => {
    expect(rowReassignInput({ dueAt: null }, value)).toEqual({ kind: "self" });
  });

  it("选了同事走派任务，截止取任务自己的并换成 dueWire", () => {
    const dueAt = new Date(2026, 10, 6, 18, 0).getTime();
    expect(
      rowReassignInput({ dueAt }, { ...value, colleague: { userUuid: "u-2", display: "Bob" } }),
    ).toEqual({
      kind: "colleague",
      colleagueUserUuid: "u-2",
      colleagueDisplay: "Bob",
      dueWire: toDueWire(dueAt),
      note: null,
    });
  });

  it("接收方不给同事组，其余给全部分组", () => {
    const plain = issueRecord();
    expect(rowAssigneeGroups(plain)).toEqual(PICKER_GROUPS);
    const received = {
      ...plain,
      assigneeKind: "colleague",
      colleague: { shareUuid: "s-1", role: "assignee" },
    } as unknown as typeof plain;
    expect(rowAssigneeGroups(received)).not.toContain("colleague");
    const sent = {
      ...received,
      colleague: { shareUuid: "s-1", role: "assigner" },
    } as unknown as typeof plain;
    expect(rowAssigneeGroups(sent)).toEqual(PICKER_GROUPS);
  });
});

describe("kindGuards", () => {
  it("只把 https 的 url 种类当成外发链接", () => {
    const url = (value: string) =>
      ({ kind: "url", value }) as unknown as Parameters<typeof isOutboundUrlLink>[0];
    expect(isOutboundUrlLink(url("https://example.com/a"))).toBe(true);
    expect(isOutboundUrlLink(url("http://example.com/a"))).toBe(false);
    expect(isOutboundUrlLink({ kind: "external", value: "https://example.com" })).toBe(false);
    expect(isOutboundUrlLink({ kind: "thread", value: "https://x" })).toBe(false);
    expect(TASK_LINKS_MAX).toBe(20);
  });

  it("同事负责与派任务信息按可选字段读", () => {
    const plain = issueRecord();
    expect(isColleagueAssignee(plain)).toBe(false);
    expect(colleagueInfoOf(plain)).toBeNull();
    const colleague = {
      ...plain,
      assigneeKind: "colleague",
      colleague: { shareUuid: "s-1", status: "pending" },
    } as unknown as typeof plain;
    expect(isColleagueAssignee(colleague)).toBe(true);
    expect(colleagueInfoOf(colleague)?.shareUuid).toBe("s-1");
  });
});
