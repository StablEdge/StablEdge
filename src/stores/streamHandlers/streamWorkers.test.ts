import { describe, expect, it, vi } from "vitest";
import type { ChatSegment, WorkerGroupData } from "../../entities/chat/types";
import { steerRunTurnId } from "../../entities/chat/userSteer";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";
import {
  handleWorkerDone,
  handleWorkerSpawned,
  handleWorkerState,
  handleWorkerTodoUpdate,
} from "./streamWorkers";

function createCtx() {
  const state = { segmentsByThread: {} } as Partial<ChatState> as ChatState;
  const set = vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    Object.assign(state, typeof updater === "function" ? updater(state) : updater);
  });
  const ctx: StreamContext = {
    threadId: "thread-1",
    assistantTurnId: "turn-1",
    get: () => state,
    set,
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

function workerGroup(state: ChatState): WorkerGroupData {
  return state.segmentsByThread["thread-1"][0].metadata?.workerGroup as WorkerGroupData;
}

/** 模拟 `user_steer_applied` 把本条流的回合换到 `-run-N`。 */
function steerTo(ctx: StreamContext, run: number) {
  ctx.rootAssistantTurnId = ctx.rootAssistantTurnId ?? ctx.assistantTurnId;
  ctx.steerRun = run;
  ctx.assistantTurnId = steerRunTurnId(ctx.rootAssistantTurnId, run);
}

function workerCards(state: ChatState): ChatSegment[] {
  return state.segmentsByThread["thread-1"].filter((seg) => seg.segType === "worker_group");
}

function cardWorkers(seg: ChatSegment): WorkerGroupData {
  return seg.metadata?.workerGroup as WorkerGroupData;
}

describe("streamWorkers across a user steer", () => {
  it("settles a worker spawned before the steer on its original card", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "检索", task: "查资料" }, ctx);
    steerTo(ctx, 1);
    handleWorkerDone({ worker_id: "w1", success: true, answer: "完成" }, ctx);

    const cards = workerCards(state);
    expect(cards).toHaveLength(1);
    expect(cards[0].turnId).toBe("turn-1");
    expect(cardWorkers(cards[0])).toEqual({
      allDone: true,
      workers: [expect.objectContaining({ id: "w1", status: "done", answer: "完成" })],
    });
  });

  it("puts a worker spawned after the steer on a card in the -run-N turn", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "检索", task: "查资料" }, ctx);
    steerTo(ctx, 1);
    handleWorkerSpawned({ worker_id: "w2", title: "核验", task: "核验" }, ctx);
    handleWorkerDone({ worker_id: "w2", success: true, answer: "对" }, ctx);

    const [before, after] = workerCards(state);
    expect(before.turnId).toBe("turn-1");
    expect(cardWorkers(before)).toEqual({
      allDone: false,
      workers: [expect.objectContaining({ id: "w1", status: "running" })],
    });
    expect(after.turnId).toBe("turn-1-run-1");
    expect(cardWorkers(after)).toEqual({
      allDone: true,
      workers: [expect.objectContaining({ id: "w2", status: "done" })],
    });
  });

  it("keeps one card when the same worker is re-spawned after the steer", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "改", task: "修", branch: "fix-a" }, ctx);
    steerTo(ctx, 1);
    handleWorkerSpawned({ worker_id: "w1", title: "改", task: "返工" }, ctx);
    steerTo(ctx, 2);
    handleWorkerDone({ worker_id: "w1", success: false, answer: "" }, ctx);

    const cards = workerCards(state);
    expect(cards).toHaveLength(1);
    expect(cards[0].turnId).toBe("turn-1");
    expect(cardWorkers(cards[0]).workers).toEqual([
      expect.objectContaining({ id: "w1", task: "返工", branch: "fix-a", status: "error" }),
    ]);
  });

  it("falls back to the current turn's card when the worker id is unknown", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "检索", task: "查资料" }, ctx);
    handleWorkerDone({ worker_id: "", success: true, answer: "" }, ctx);

    expect(cardWorkers(workerCards(state)[0])).toEqual({
      allDone: false,
      workers: [expect.objectContaining({ id: "w1", status: "running" })],
    });
  });
});

describe("streamWorkers", () => {
  it("keeps each worker and its actual model key in the aggregate segment", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned(
      { worker_id: "w1", title: "检索", task: "查资料", model_key: "anthropic/claude-a" },
      ctx,
    );
    handleWorkerSpawned(
      { worker_id: "w2", title: "核验", task: "核验结论", model_key: "openai/gpt-b" },
      ctx,
    );

    expect(workerGroup(state).workers).toEqual([
      expect.objectContaining({ id: "w1", modelKey: "anthropic/claude-a", status: "running" }),
      expect.objectContaining({ id: "w2", modelKey: "openai/gpt-b", status: "running" }),
    ]);
  });

  it("keeps a known model tier and drops unknown values", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "快查", task: "找", tier: "fast" }, ctx);
    handleWorkerSpawned({ worker_id: "w2", title: "怪", task: "看", tier: "turbo" }, ctx);
    handleWorkerSpawned({ worker_id: "w1", title: "快查", task: "再找" }, ctx);

    const [first, second] = workerGroup(state).workers;
    expect(first.tier).toBe("fast");
    expect(second.tier).toBeUndefined();
  });

  it("marks a worker preparing its sandbox until it runs, taking the final branch name", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "改", task: "修", branch: "task-a" }, ctx);
    handleWorkerState({ worker_id: "w1", phase: "snapshotting" }, ctx);
    expect(workerGroup(state).workers[0].preparing).toBe(true);
    handleWorkerState({ worker_id: "w1", phase: "running", branch: "task-a-2" }, ctx);
    expect(workerGroup(state).workers[0]).toEqual(
      expect.objectContaining({ preparing: undefined, branch: "task-a-2" }),
    );
  });

  it("keeps the sandbox branch name from worker_spawned across a re-spawn", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "改", task: "修", branch: "fix-login" }, ctx);
    handleWorkerSpawned({ worker_id: "w2", title: "读", task: "看" }, ctx);
    handleWorkerSpawned({ worker_id: "w1", title: "改", task: "返工" }, ctx);

    expect(workerGroup(state).workers).toEqual([
      expect.objectContaining({ id: "w1", branch: "fix-login", task: "返工" }),
      expect.objectContaining({ id: "w2", branch: undefined }),
    ]);
  });

  it("updates status and accepts model_key from worker_done", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "检索", task: "查资料" }, ctx);
    handleWorkerDone(
      {
        worker_id: "w1",
        success: true,
        answer: "完成",
        model_key: "anthropic/claude-final",
      },
      ctx,
    );

    expect(workerGroup(state)).toEqual({
      allDone: true,
      workers: [
        expect.objectContaining({
          id: "w1",
          status: "done",
          answer: "完成",
          modelKey: "anthropic/claude-final",
        }),
      ],
    });
  });

  it("marks a user-stopped worker as cancelled and still settles the group", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "检索", task: "查资料" }, ctx);
    handleWorkerDone({ worker_id: "w1", success: false, cancelled: true, answer: "" }, ctx);

    expect(workerGroup(state)).toEqual({
      allDone: true,
      workers: [expect.objectContaining({ id: "w1", status: "cancelled" })],
    });
  });

  it("attaches a worker's own checklist to its row even after the turn moved on", () => {
    const { state, ctx } = createCtx();
    handleWorkerSpawned({ worker_id: "w1", title: "检索", task: "查资料" }, ctx);
    handleWorkerSpawned({ worker_id: "w2", title: "核验", task: "核验" }, ctx);
    const todos = [
      { id: "todo-1", content: "读代码", activeForm: "正在读代码", status: "completed" },
      { id: "todo-2", content: "写结论", activeForm: "正在写结论", status: "in_progress" },
    ];

    handleWorkerTodoUpdate({ worker_id: "w2", todos }, { ...ctx, assistantTurnId: "turn-later" });

    const [first, second] = workerGroup(state).workers;
    expect(first.todos).toBeUndefined();
    expect(second.todos).toEqual(todos);
    expect(state.segmentsByThread["thread-1"].some((seg) => seg.segType === "todo_list")).toBe(
      false,
    );
  });
});
