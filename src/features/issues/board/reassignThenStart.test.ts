/**
 * 看板派单框选好负责人后的写操作：先改派，选「我自己」时再开始。
 * 本人任务走 `selfStart`；同事派给我的任务走派任务那套开始（宿主不让它走 `issue_self_start`）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const runReceivedStart = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../colleague/receivedStart", () => ({ runReceivedStart }));

import type { IssueRecord } from "../../../generated/commands";
import type { AssigneeValue } from "../assigneeValue";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import { reassignThenStart } from "./reassignThenStart";

const reassign = vi.fn(async () => undefined);
const selfStart = vi.fn(async () => undefined);

const PICK_SELF: AssigneeValue = {
  assignee: "self",
  assigneeThread: "",
  reviewer: "human",
  reviewerThread: "",
};
const PICK_NEW_THREAD: AssigneeValue = { ...PICK_SELF, assignee: "newThread" };

const AGENT_TODO = issueRecord({ id: "agent-todo", status: "idle", activity: "idle" });

/** 同事派给我、我交给过 Agent 的任务。 */
function receivedWithAgent(taskStatus: string, startedAt: number | null): IssueRecord {
  return {
    ...issueRecord({ id: "rcv", status: "idle", activity: "idle" }),
    colleague: {
      shareUuid: "share-1",
      requestId: "req-1",
      role: "assignee",
      assigneeUserUuid: "alice",
      assigneeDisplay: "Alice",
      status: taskStatus,
      statusAt: 1,
      reason: null,
      reasonCode: null,
      suggestUserUuid: null,
      submittedSummary: null,
      startedAt,
    },
  } as IssueRecord;
}

describe("reassignThenStart", () => {
  beforeEach(() => {
    for (const fn of [reassign, selfStart, runReceivedStart]) fn.mockClear();
    useIssuesStore.setState({ reassign, selfStart });
  });

  it("选 Agent：只改派，不开始", async () => {
    await reassignThenStart(AGENT_TODO, PICK_NEW_THREAD);
    expect(reassign).toHaveBeenCalledWith("agent-todo", expect.objectContaining({ kind: "agent" }));
    expect(selfStart).not.toHaveBeenCalled();
    expect(runReceivedStart).not.toHaveBeenCalled();
  });

  it("普通任务选「我自己」：改派后走本人开始做", async () => {
    await reassignThenStart(AGENT_TODO, PICK_SELF);
    expect(reassign).toHaveBeenCalledWith("agent-todo", { kind: "self" });
    expect(selfStart).toHaveBeenCalledWith("agent-todo");
    expect(runReceivedStart).not.toHaveBeenCalled();
  });

  it("同事派给我的任务选「我自己」：改派后走派任务的开始做，不走本人开始做", async () => {
    await reassignThenStart(receivedWithAgent("accepted", null), PICK_SELF);
    expect(reassign).toHaveBeenCalledWith("rcv", { kind: "self" });
    expect(runReceivedStart).toHaveBeenCalledWith("rcv", "start");
    expect(selfStart).not.toHaveBeenCalled();
  });

  it("同事派给我的任务已经点过开始、或派任务状态不能开始：只改派", async () => {
    await reassignThenStart(receivedWithAgent("accepted", 5), PICK_SELF);
    await reassignThenStart(receivedWithAgent("submitted", null), PICK_SELF);
    expect(reassign).toHaveBeenCalledTimes(2);
    expect(runReceivedStart).not.toHaveBeenCalled();
    expect(selfStart).not.toHaveBeenCalled();
  });

  it("改派失败就不再开始，错误原样抛出", async () => {
    reassign.mockRejectedValueOnce(new Error("boom"));
    await expect(reassignThenStart(receivedWithAgent("accepted", null), PICK_SELF)).rejects.toThrow(
      "boom",
    );
    expect(runReceivedStart).not.toHaveBeenCalled();
  });
});
