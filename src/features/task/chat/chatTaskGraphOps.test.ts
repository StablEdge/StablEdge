import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import type { StreamContext } from "../../../stores/streamHandlers/streamSegments";
import { TASK_GRAPH_OPERATION } from "../constants";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
const RESOURCES = {
  default_model_key: "m1",
  models: [{ model_key: "m1", name: "Model 1" }],
  remote_targets: [],
  agent_tools: [],
};
vi.mock("../builder/taskBuilderResources", () => ({
  loadTaskBuilderResources: async () => RESOURCES,
}));

const { handleChatTaskGraphOp } = await import("./chatTaskGraphOps");
const {
  latestTaskDraft,
  readTaskDraft,
  taskBuilderRequestFields,
  saveChatTaskDraft,
  blankTaskDraft,
} = await import("./chatTaskDraft");

const THREAD = "thread-1";

function makeContext(turnId: string, segments: ChatSegment[] = []) {
  const state = { segmentsByThread: { [THREAD]: segments } };
  const ctx = {
    threadId: THREAD,
    assistantTurnId: turnId,
    get: () => state,
    set: (partial: unknown) => {
      const next = typeof partial === "function" ? partial(state) : partial;
      Object.assign(state, next);
    },
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { ctx, state };
}

const opEvent = (operationId: string, operation: string, args: Record<string, unknown> = {}) => ({
  type: "task_graph_op",
  operation_id: operationId,
  operation,
  arguments: args,
});

async function settle() {
  await vi.waitFor(() => expect(invokeCmd).toHaveBeenCalled());
}

describe("对话页任务档改图操作", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(undefined);
  });

  it("改图操作在当前轮追加任务草稿卡片并回传成功", async () => {
    const { ctx, state } = makeContext("turn-a");
    handleChatTaskGraphOp(
      opEvent("op-1", TASK_GRAPH_OPERATION.ADD_NODE, { node_type: "script", after: "start" }),
      ctx,
    );
    await settle();

    const segments = state.segmentsByThread[THREAD];
    expect(segments).toHaveLength(1);
    expect(segments[0].segType).toBe("task_draft");
    expect(segments[0].turnId).toBe("turn-a");
    expect(readTaskDraft(segments[0])?.nodes.some((n) => n.data.nodeType === "script")).toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(
      "agent_submit_task_graph_operation_result",
      expect.objectContaining({ operationId: "op-1", success: true }),
    );
  });

  it("只读快照不产生卡片", async () => {
    const { ctx, state } = makeContext("turn-a");
    handleChatTaskGraphOp(opEvent("op-1", TASK_GRAPH_OPERATION.SNAPSHOT), ctx);
    await settle();
    expect(state.segmentsByThread[THREAD]).toHaveLength(0);
  });

  it("同一轮原地更新，新一轮基于上一版追加新卡片", async () => {
    const { ctx, state } = makeContext("turn-a");
    handleChatTaskGraphOp(
      opEvent("op-1", TASK_GRAPH_OPERATION.ADD_NODE, { node_type: "script", after: "start" }),
      ctx,
    );
    await settle();
    invokeCmd.mockClear();
    handleChatTaskGraphOp(
      opEvent("op-2", TASK_GRAPH_OPERATION.ADD_NODE, { node_type: "notify" }),
      ctx,
    );
    await settle();
    expect(state.segmentsByThread[THREAD]).toHaveLength(1);

    const next = makeContext("turn-b", state.segmentsByThread[THREAD]);
    invokeCmd.mockClear();
    handleChatTaskGraphOp(
      opEvent("op-3", TASK_GRAPH_OPERATION.SET_TASK_META, { name: "日报" }),
      next.ctx,
    );
    await settle();
    const segments = next.state.segmentsByThread[THREAD];
    expect(segments).toHaveLength(2);
    const first = readTaskDraft(segments[0]);
    const latest = latestTaskDraft(segments);
    expect(latest?.taskId).toBe(first?.taskId);
    expect(latest?.meta.name).toBe("日报");
    expect(latest?.nodes).toHaveLength(first?.nodes.length ?? -1);
  });

  it("非法操作回传失败且不改草稿", async () => {
    const { ctx, state } = makeContext("turn-a");
    handleChatTaskGraphOp(
      opEvent("op-1", TASK_GRAPH_OPERATION.REMOVE_NODE, { node_id: "start" }),
      ctx,
    );
    await settle();
    expect(state.segmentsByThread[THREAD]).toHaveLength(0);
    expect(invokeCmd).toHaveBeenCalledWith(
      "agent_submit_task_graph_operation_result",
      expect.objectContaining({ operationId: "op-1", success: false }),
    );
  });

  it("请求携带最新草稿的任务 ID 与图快照", async () => {
    const { ctx, state } = makeContext("turn-a");
    expect((await taskBuilderRequestFields([], "m1")).task_builder_context.task_id).toBeUndefined();
    handleChatTaskGraphOp(
      opEvent("op-1", TASK_GRAPH_OPERATION.ADD_NODE, { node_type: "script", after: "start" }),
      ctx,
    );
    await settle();
    const fields = await taskBuilderRequestFields(state.segmentsByThread[THREAD], "m1");
    expect(fields.task_builder).toBe(true);
    expect(fields.task_builder_context.resources).toBe(RESOURCES);
    expect(fields.task_builder_context.task_id).toBe(
      latestTaskDraft(state.segmentsByThread[THREAD])?.taskId,
    );
    expect(fields.task_builder_context.node_schemas.length).toBeGreaterThan(0);
  });
});

describe("一个会话管理多个任务", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(undefined);
  });

  async function run(ctx: StreamContext, operation: string, args: Record<string, unknown> = {}) {
    invokeCmd.mockClear();
    handleChatTaskGraphOp(opEvent(`op-${operation}-${Math.random()}`, operation, args), ctx);
    await settle();
    const call = invokeCmd.mock.calls.find(
      ([cmd]) => cmd === "agent_submit_task_graph_operation_result",
    );
    const payload = call?.[1] as { success: boolean; resultJson?: string; error?: string };
    if (!payload.success) throw new Error(payload.error);
    return JSON.parse(payload.resultJson ?? "{}") as Record<string, unknown>;
  }

  it("task_new 另起任务，graph_* 作用于新的当前任务，task_open 可切回", async () => {
    const { ctx, state } = makeContext("turn-a");
    await run(ctx, TASK_GRAPH_OPERATION.ADD_NODE, { node_type: "script", after: "start" });
    const first = latestTaskDraft(state.segmentsByThread[THREAD])!;

    const created = await run(ctx, TASK_GRAPH_OPERATION.TASK_NEW, { name: "周报" });
    await run(ctx, TASK_GRAPH_OPERATION.ADD_NODE, { node_type: "notify" });
    const segments = state.segmentsByThread[THREAD];
    const second = latestTaskDraft(segments)!;
    expect(second.taskId).toBe(created.task_id);
    expect(second.taskId).not.toBe(first.taskId);
    expect(second.meta.name).toBe("周报");
    expect(second.nodes.some((n) => n.data.nodeType === "notify")).toBe(true);
    expect(latestTaskDraft(segments, first.taskId)?.nodes).toHaveLength(first.nodes.length);

    await run(ctx, TASK_GRAPH_OPERATION.TASK_OPEN, { task_id: first.taskId });
    const after = state.segmentsByThread[THREAD];
    expect(after).toHaveLength(2);
    expect(latestTaskDraft(after)?.taskId).toBe(first.taskId);

    const fields = (await taskBuilderRequestFields(after, "m1")).task_builder_context;
    expect(fields.multi_task).toBe(true);
    expect(fields.task_id).toBe(first.taskId);
    expect(fields.drafts.map((d) => d.task_id)).toEqual([first.taskId, second.taskId]);
  });

  it("task_open 把任务中心的任务载入为草稿，task_list 同时列出两边", async () => {
    const { useTaskStore } = await import("../taskStore");
    useTaskStore.setState({
      tasksLoaded: true,
      tasks: [
        {
          id: "task-center-1",
          name: "日报",
          enabled: false,
          schedule: null,
          updatedAt: "",
          nextDueAt: null,
        },
      ],
    });
    const { ctx, state } = makeContext("turn-a");
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === "task_get"
        ? {
            id: "task-center-1",
            name: "日报",
            enabled: false,
            schedule: null,
            workspace: "D:/work",
            createdAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-02T00:00:00.000Z",
            graph: {
              nodes: [
                { type: "start", id: "start" },
                { type: "end", id: "end" },
              ],
              edges: [],
              layout: {},
            },
          }
        : undefined,
    );
    handleChatTaskGraphOp(
      opEvent("op-open", TASK_GRAPH_OPERATION.TASK_OPEN, { task_id: "task-center-1" }),
      ctx,
    );
    await vi.waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(
        "agent_submit_task_graph_operation_result",
        expect.objectContaining({ operationId: "op-open", success: true }),
      ),
    );
    const draft = latestTaskDraft(state.segmentsByThread[THREAD])!;
    expect(draft.taskId).toBe("task-center-1");
    expect(draft.workspace).toBe("D:/work");
    expect(draft.savedAt).toBe("2026-09-02T00:00:00.000Z");
    expect(draft.dirty).toBe(false);

    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(undefined);
    const listed = await run(ctx, TASK_GRAPH_OPERATION.TASK_LIST);
    expect(listed.current_task_id).toBe("task-center-1");
    expect(listed.task_center).toEqual([
      { task_id: "task-center-1", name: "日报", enabled: false },
    ]);
  });

  it("task_open 找不到任务时回传失败", async () => {
    const { ctx } = makeContext("turn-a");
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === "task_get") throw new Error("not found");
    });
    await expect(
      run(ctx, TASK_GRAPH_OPERATION.TASK_OPEN, { task_id: "missing" }),
    ).rejects.toThrow();
  });
});

describe("保存对话草稿", () => {
  beforeEach(() => invokeCmd.mockReset());

  it("任务中心里有更新的修改时拒绝覆盖", async () => {
    const draft = { ...blankTaskDraft(), savedAt: "2026-09-29T10:00:00.000Z", dirty: true };
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === "task_get" ? { updatedAt: "2026-09-29T11:00:00.000Z" } : undefined,
    );
    await expect(saveChatTaskDraft(draft)).rejects.toThrow();
    expect(invokeCmd).not.toHaveBeenCalledWith("task_save", expect.anything());
  });
});
