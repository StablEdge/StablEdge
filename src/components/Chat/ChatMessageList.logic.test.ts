import { describe, expect, it } from "vitest";
import type { TodoItem } from "../../entities/chat/types";
import type { RenderTurn, StoredPlan } from "../../stores/chatStore";
import { findActivePlanPart, findDockedTodoPart } from "./ChatMessageList.logic";

const HARNESS_RESUME = {
  schemaVersion: 1,
  planId: "p",
  revision: 1,
  lifecycle: "active" as const,
  resumable: true,
  interrupted: false,
  currentTodoIndex: 0,
};

function plan(id: string, status: string, allDone = false, harness = true): StoredPlan {
  return {
    plan_id: id,
    title: id,
    summary: "",
    status,
    ...(harness ? { harnessResume: { ...HARNESS_RESUME, planId: id } } : {}),
    todos: [
      {
        id: `${id}-todo`,
        content: "Do work",
        status: allDone ? "completed" : "in_progress",
      },
    ],
  };
}

function assistantTurn(turnId: string, planPart?: StoredPlan): RenderTurn {
  return {
    turnId,
    role: "assistant",
    createdAt: 0,
    endedAt: 0,
    parts: planPart
      ? [
          {
            type: "plan",
            seqNo: 1,
            plan: planPart,
          },
        ]
      : [],
    toolCalls: [],
  };
}

describe("findActivePlanPart", () => {
  it("returns an executing plan part with its turn id", () => {
    const active = findActivePlanPart([assistantTurn("a1", plan("p1", "executing"))]);

    expect(active?.turnId).toBe("a1");
    expect(active?.part.plan.plan_id).toBe("p1");
  });

  it("ignores executing plans whose todos are all completed", () => {
    expect(findActivePlanPart([assistantTurn("a1", plan("p1", "executing", true))])).toBeNull();
  });

  it("never docks a Plan-mode plan handed to Lite execution (no 0/N bar left behind)", () => {
    expect(
      findActivePlanPart([assistantTurn("a1", plan("p1", "executing", false, false))]),
    ).toBeNull();
    expect(
      findActivePlanPart([assistantTurn("a1", plan("p1", "handed_off", false, false))]),
    ).toBeNull();
  });

  it("returns null when no plan part exists", () => {
    expect(findActivePlanPart([assistantTurn("a1")])).toBeNull();
  });

  it("uses the latest active plan when multiple turns have plan parts", () => {
    const active = findActivePlanPart([
      assistantTurn("a1", plan("old", "executing")),
      assistantTurn("a2", plan("latest", "executing")),
    ]);

    expect(active?.turnId).toBe("a2");
    expect(active?.part.plan.plan_id).toBe("latest");
  });
});

function todoTurn(turnId: string, lists: Array<TodoItem["status"][]>): RenderTurn {
  return {
    turnId,
    role: "assistant",
    createdAt: 0,
    endedAt: 0,
    parts: lists.map((statuses, index) => ({
      type: "todo_list" as const,
      seqNo: index + 1,
      todos: statuses.map((status, i) => ({
        id: `${turnId}-${index}-${i}`,
        content: `step ${i}`,
        activeForm: `doing ${i}`,
        status,
      })),
    })),
    toolCalls: [],
  };
}

describe("findDockedTodoPart", () => {
  it("pins the latest list while it still has unfinished items", () => {
    const pinned = findDockedTodoPart([
      todoTurn("a1", [["pending"]]),
      todoTurn("a2", [["completed", "in_progress"]]),
    ]);

    expect(pinned?.turnId).toBe("a2");
    expect(pinned?.part.seqNo).toBe(1);
  });

  it("does not fall back to an abandoned older list once the latest one is done", () => {
    expect(
      findDockedTodoPart([todoTurn("a1", [["in_progress", "pending"], ["completed"]])]),
    ).toBeNull();
    expect(
      findDockedTodoPart([todoTurn("a1", [["pending"]]), todoTurn("a2", [["completed"]])]),
    ).toBeNull();
  });

  it("skips turns without todo lists", () => {
    const pinned = findDockedTodoPart([todoTurn("a1", [["pending"]]), todoTurn("a2", [])]);
    expect(pinned?.turnId).toBe("a1");
  });

  it("keeps an unfinished list pinned across later rounds that never touch it", () => {
    const userTurn = (turnId: string): RenderTurn => ({
      turnId,
      role: "user",
      createdAt: 0,
      endedAt: 0,
      parts: [],
      toolCalls: [],
    });
    const pinned = findDockedTodoPart([
      userTurn("u1"),
      todoTurn("a1", [["completed", "in_progress", "pending"]]),
      userTurn("u2"),
      todoTurn("a2", []),
      userTurn("u3"),
      todoTurn("a3", []),
    ]);
    expect(pinned?.turnId).toBe("a1");
  });
});
