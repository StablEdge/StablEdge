import { describe, expect, it, vi } from "vitest";
import {
  applyTodoDelta,
  handleAwaitUserConfirm,
  handlePlanDone,
  handlePlanExecuteStarted,
  handlePlanStart,
  handleTodoDelta,
  upsertPlanSegment,
} from "./streamPlan";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";
import type { ChatSegment, PlanTodo, StoredPlan } from "../../entities/chat/types";

const streamNotificationState = vi.hoisted(() => ({
  notifyPlanConfirmation: vi.fn(),
}));

vi.mock("./streamNotifications", () => streamNotificationState);

function createCtx(initial: ChatSegment[] = []) {
  const state = {
    segmentsByThread: { "thread-1": initial },
    statusText: null,
    statusTextByThread: {},
    activeThreadId: "thread-1",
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
  todos: [{ id: "t1", content: "first", status: "pending" }],
};

describe("streamPlan status text helpers", () => {
  it("handlePlanStart sets statusText", () => {
    const { state, ctx } = createCtx();
    handlePlanStart(ctx);
    expect(state.statusText).toBe("@i18n:plan.statusLine.generating");
  });

  it("handleAwaitUserConfirm sets statusText", () => {
    const { state, ctx } = createCtx();
    handleAwaitUserConfirm(ctx);
    expect(state.statusText).toBe("@i18n:plan.statusLine.awaitingConfirm");
    expect(streamNotificationState.notifyPlanConfirmation).toHaveBeenCalledWith(
      "thread-1",
      "turn-a",
      undefined,
    );
  });

  it("handleAwaitUserConfirm passes this turn's latest plan id so the reminder can scroll to it", () => {
    const older = baseSeg({ id: "seg-old", turnId: "turn-z", metadata: { plan: { ...plan } } });
    const current = baseSeg({
      id: "seg-new",
      metadata: { plan: { ...plan, plan_id: "plan-2" } },
    });
    const { ctx } = createCtx([older, current]);
    handleAwaitUserConfirm(ctx);
    expect(streamNotificationState.notifyPlanConfirmation).toHaveBeenLastCalledWith(
      "thread-1",
      "turn-a",
      "plan-2",
    );
  });
});

describe("upsertPlanSegment / handlePlanDone", () => {
  it("creates a plan segment with metadata", () => {
    const { state, ctx } = createCtx();
    upsertPlanSegment(ctx, plan);
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0].segType).toBe("plan");
    expect(segs[0].metadata?.plan).toMatchObject({ plan_id: "plan-1" });
  });

  it("handlePlanDone is a no-op without evt.plan", () => {
    const { state, ctx } = createCtx();
    handlePlanDone({}, ctx);
    expect(state.segmentsByThread["thread-1"]).toEqual([]);
  });

  it("handlePlanExecuteStarted upserts plan with status=executing", () => {
    const { state, ctx } = createCtx();
    handlePlanExecuteStarted({ plan }, ctx);
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    const stored = segs[0].metadata?.plan as StoredPlan | undefined;
    expect(stored?.status).toBe("executing");
    expect(state.statusText).toBe("@i18n:plan.statusLine.executing");
  });
});

describe("applyTodoDelta", () => {
  it("merges incoming todo with existing one of the same id", () => {
    const planSeg = baseSeg({
      metadata: { plan: { ...plan } },
    });
    const { state, ctx } = createCtx([planSeg]);

    const update: PlanTodo = { id: "t1", content: "first updated", status: "in_progress" };
    applyTodoDelta(ctx, update);

    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos[0]).toEqual(update);
  });

  it("appends a new todo when id is unknown", () => {
    const planSeg = baseSeg({
      metadata: { plan: { ...plan } },
    });
    const { state, ctx } = createCtx([planSeg]);

    const newTodo: PlanTodo = { id: "t2", content: "second", status: "pending" };
    applyTodoDelta(ctx, newTodo);

    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos).toHaveLength(2);
    expect(stored.todos[1]).toEqual(newTodo);
  });

  it("ignores plan segments whose plan_id does not match the filter", () => {
    const planSeg = baseSeg({
      metadata: { plan: { ...plan } },
    });
    const { state, ctx } = createCtx([planSeg]);

    applyTodoDelta(
      ctx,
      { id: "t1", content: "should not apply", status: "completed" },
      "different-plan",
    );

    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos[0].content).toBe("first");
  });

  it("handleTodoDelta is a no-op without evt.todo", () => {
    const planSeg = baseSeg({
      metadata: { plan: { ...plan } },
    });
    const { state, ctx } = createCtx([planSeg]);
    handleTodoDelta({}, ctx);
    const stored = state.segmentsByThread["thread-1"][0].metadata?.plan as StoredPlan;
    expect(stored.todos[0].content).toBe("first");
  });
});
