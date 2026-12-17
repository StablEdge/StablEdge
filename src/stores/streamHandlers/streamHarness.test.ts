import { describe, expect, it, vi } from "vitest";
import {
  applyTodoStatus,
  handleExecutorTodoUpdate,
  handleHarnessCheckpoint,
  handleHarnessPlan,
  handleHarnessSummary,
  handleTodoStatus,
} from "./streamHarness";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";
import type { ChatSegment, StoredPlan } from "../../entities/chat/types";

function createCtx(initial: ChatSegment[] = []) {
  const state = {
    segmentsByThread: { "thread-1": initial },
    statusText: null,
  } as Partial<ChatState> as ChatState;

  const set = vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    const partial = typeof updater === "function" ? updater(state) : updater;
    Object.assign(state, partial);
  });

  const ctx: StreamContext = {
    threadId: "thread-1",
    assistantTurnId: "turn-a",
    get: () => state,
    set,
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

const baseSeg = (overrides: Partial<ChatSegment> = {}): ChatSegment => ({
  id: "seg-1",
  threadId: "thread-1",
  turnId: "turn-a",
  seqNo: 1,
  createdAt: 1000,
  role: "assistant",
  segType: "plan",
  content: "",
  ...overrides,
});

const plan: StoredPlan = {
  plan_id: "plan-1",
  title: "Demo",
  summary: "summary",
  todos: [
    { id: "t1", content: "first", status: "in_progress" },
    { id: "t2", content: "second", status: "pending" },
  ],
};

describe("handleHarnessPlan", () => {
  it("stores the plan as an executing plan segment (reuses plan UI)", () => {
    const { state, ctx } = createCtx();
    handleHarnessPlan(
      { plan: { ...plan, todos: plan.todos.map((t) => ({ ...t, status: "pending" as const })) } },
      ctx,
    );
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0].segType).toBe("plan");
    const stored = segs[0].metadata?.plan as StoredPlan;
    expect(stored.status).toBe("executing");
    // 与后端执行态一致：首个 todo 落卡即 in_progress。
    expect(stored.todos[0].status).toBe("in_progress");
    expect(stored.todos[1].status).toBe("pending");
  });

  it("is a no-op without evt.plan", () => {
    const { state, ctx } = createCtx();
    handleHarnessPlan({}, ctx);
    expect(state.segmentsByThread["thread-1"]).toEqual([]);
  });
});

describe("handleHarnessCheckpoint", () => {
  it("persists the resumable revision on the matching plan", () => {
    const { state, ctx } = createCtx([baseSeg({ metadata: { plan: { ...plan } } })]);
    handleHarnessCheckpoint(
      {
        schema_version: 1,
        plan_id: "plan-1",
        revision: 7,
        lifecycle: "active",
        resumable: true,
        current_todo_index: 1,
        current_todo_id: "t2",
        current_todo_status: "in_progress",
        current_execution_todos: [
          { id: "e1", content: "detail", activeForm: "doing detail", status: "in_progress" },
        ],
      },
      ctx,
    );
    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.harnessResume).toMatchObject({
      planId: "plan-1",
      revision: 7,
      resumable: true,
      interrupted: false,
      currentTodoIndex: 1,
    });
    expect(stored.executionTodos?.t2[0].id).toBe("e1");
  });
});

describe("handleExecutorTodoUpdate", () => {
  it("nests Executor L2 todos under the matching Planner L1 todo", () => {
    const { state, ctx } = createCtx([baseSeg({ metadata: { plan: { ...plan } } })]);
    handleExecutorTodoUpdate(
      {
        plan_id: "plan-1",
        parent_todo_id: "t1",
        todos: [{ id: "e1", content: "detail", activeForm: "doing detail", status: "pending" }],
      },
      ctx,
    );
    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.executionTodos?.t1).toEqual([
      { id: "e1", content: "detail", activeForm: "doing detail", status: "pending" },
    ]);
  });
});

describe("applyTodoStatus / handleTodoStatus", () => {
  it("updates only the matched todo status without touching content", () => {
    const { state, ctx } = createCtx([baseSeg({ metadata: { plan: { ...plan } } })]);
    handleTodoStatus({ todo_id: "t1", index: 0, status: "completed" }, ctx);
    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos[0]).toMatchObject({ id: "t1", content: "first", status: "completed" });
    expect(stored.todos[1].status).toBe("pending");
  });

  it("migrates forced_pass to completed_unverified with marker", () => {
    const { state, ctx } = createCtx([baseSeg({ metadata: { plan: { ...plan } } })]);
    handleTodoStatus({ todo_id: "t1", index: 0, status: "forced_pass" }, ctx);
    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos[0]).toMatchObject({
      status: "completed_unverified",
      forcedPass: true,
    });
  });

  it("stores review states and reviewer feedback", () => {
    const { state, ctx } = createCtx([baseSeg({ metadata: { plan: { ...plan } } })]);
    handleTodoStatus(
      {
        todo_id: "t1",
        index: 0,
        status: "revision_required",
        reason: "missing test",
        feedback: "run pytest",
      },
      ctx,
    );
    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos[0]).toMatchObject({
      status: "revision_required",
      reviewReason: "missing test",
      reviewFeedback: "run pytest",
    });
  });

  it("falls back to index matching when todo_id is empty", () => {
    const { state, ctx } = createCtx([baseSeg({ metadata: { plan: { ...plan } } })]);
    applyTodoStatus(ctx, "", 1, "in_progress");
    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos[1].status).toBe("in_progress");
  });

  it("ignores unknown status values", () => {
    const { state, ctx } = createCtx([baseSeg({ metadata: { plan: { ...plan } } })]);
    handleTodoStatus({ todo_id: "t1", index: 0, status: "bogus" }, ctx);
    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos[0].status).toBe("in_progress");
  });
});

describe("handleHarnessSummary", () => {
  it("appends a harness_summary segment", () => {
    const { state, ctx } = createCtx();
    handleHarnessSummary({ summary: "全部完成，产物 output.xlsx" }, ctx);
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0].segType).toBe("harness_summary");
    expect(segs[0].content).toBe("全部完成，产物 output.xlsx");
  });

  it("is a no-op for empty summary", () => {
    const { state, ctx } = createCtx();
    handleHarnessSummary({ summary: "  " }, ctx);
    expect(state.segmentsByThread["thread-1"]).toEqual([]);
  });
});
