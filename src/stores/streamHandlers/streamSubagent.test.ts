import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleSubagentSpawned,
  handleSubagentThinking,
  handleSubagentToken,
  handleSubagentToolStart,
  handleSubagentToolResult,
  handleSubagentDone,
  handleSubagentTodoUpdate,
} from "./streamSubagent";
import { singleChunk } from "../threadChunkFixture";
import { CMD } from "../../platform/commands";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";
import { isThreadHydrated, resetThreadHydration } from "../chatHydrationGate";

const invokeCmdMock = vi.fn((..._args: unknown[]) => Promise.resolve({}));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
  CommandError: { is: () => false },
}));

const SUB_TID = "subagent-w1";

function createCtx() {
  const state = { segmentsByThread: {} } as Partial<ChatState> as ChatState;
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

beforeEach(() => {
  invokeCmdMock.mockClear();
});

describe("handleSubagentSpawned", () => {
  it("creates a hidden thread and seeds the task as a user segment", () => {
    const { state, ctx } = createCtx();
    handleSubagentSpawned({ worker_id: "w1", title: "调研标题", task: "完整任务指令" }, ctx);

    expect(invokeCmdMock).toHaveBeenCalledWith(
      "thread_create",
      expect.objectContaining({ id: SUB_TID, hidden: true, parentThreadId: "thread-1" }),
    );
    const segs = state.segmentsByThread[SUB_TID];
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ role: "user", segType: "user", content: "完整任务指令" });
  });

  it("does not reseed an already-initialised subagent thread", () => {
    const { state, ctx } = createCtx();
    handleSubagentSpawned({ worker_id: "w1", task: "task" }, ctx);
    handleSubagentSpawned({ worker_id: "w1", task: "task" }, ctx);
    expect(state.segmentsByThread[SUB_TID]).toHaveLength(1);
  });

  it("opens the persistence gate for a fresh subagent thread", async () => {
    resetThreadHydration();
    const { ctx } = createCtx();
    handleSubagentSpawned({ worker_id: "w1", task: "task" }, ctx);
    await vi.waitFor(() => expect(isThreadHydrated(SUB_TID)).toBe(true));
    expect(ctx.scheduleSave).toHaveBeenCalledWith(SUB_TID, expect.any(Array));
  });

  it("merges persisted history before opening the gate for a reused instance thread", async () => {
    resetThreadHydration();
    const history = [
      {
        id: "seg-inst-1-1",
        threadId: "inst-1",
        turnId: "old-turn",
        seqNo: 1,
        role: "user",
        segType: "user",
        content: "上一轮任务",
        createdAt: 1,
      },
    ];
    invokeCmdMock.mockImplementation((cmd: unknown) =>
      Promise.resolve(cmd === CMD.THREAD_MESSAGES_LOAD_CHUNK ? singleChunk(history, 7) : {}),
    );
    const { state, ctx } = createCtx();
    const worker = { worker_id: "w1", instance_thread_id: "inst-1" };
    handleSubagentSpawned({ ...worker, task: "新任务" }, ctx);
    handleSubagentToken({ ...worker, content: "新输出" }, ctx);
    await vi.waitFor(() => expect(isThreadHydrated("inst-1")).toBe(true));
    const segs = state.segmentsByThread["inst-1"];
    expect(segs.map((s) => s.content)).toEqual(["上一轮任务", "新任务", "新输出"]);
    expect(segs.map((s) => s.seqNo)).toEqual([1, 2, 3]);
    expect(new Set(segs.map((s) => s.id)).size).toBe(3);
    invokeCmdMock.mockImplementation(() => Promise.resolve({}));
  });

  it("keeps the gate closed when reused history cannot be loaded", async () => {
    resetThreadHydration();
    invokeCmdMock.mockImplementation((cmd: unknown) =>
      cmd === CMD.THREAD_MESSAGES_LOAD_CHUNK
        ? Promise.reject(new Error("db"))
        : Promise.resolve({}),
    );
    const { ctx } = createCtx();
    handleSubagentSpawned({ worker_id: "w1", instance_thread_id: "inst-2", task: "t" }, ctx);
    await vi.waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD_CHUNK, {
        threadId: "inst-2",
        afterOrd: null,
      }),
    );
    await Promise.resolve();
    expect(isThreadHydrated("inst-2")).toBe(false);
    expect(ctx.scheduleSave).not.toHaveBeenCalled();
    invokeCmdMock.mockImplementation(() => Promise.resolve({}));
  });

  it("ignores events without worker_id", () => {
    const { state, ctx } = createCtx();
    handleSubagentSpawned({ task: "x" }, ctx);
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(Object.keys(state.segmentsByThread)).toHaveLength(0);
  });
});

describe("subagent live activity routing", () => {
  it("routes thinking/token by worker_id and merges consecutive chunks", () => {
    const { state, ctx } = createCtx();
    handleSubagentThinking({ worker_id: "w1", content: "想一" }, ctx);
    handleSubagentThinking({ worker_id: "w1", content: "想二" }, ctx);
    handleSubagentToken({ worker_id: "w1", content: "答一" }, ctx);
    handleSubagentToken({ worker_id: "w1", content: "答二" }, ctx);

    const segs = state.segmentsByThread[SUB_TID];
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ segType: "thinking", content: "想一想二" });
    expect(segs[1]).toMatchObject({ segType: "assistant_final", content: "答一答二" });
  });

  it("writes tool_call and tool_result segments with call metadata", () => {
    const { state, ctx } = createCtx();
    handleSubagentToolStart(
      { worker_id: "w1", tool: "browser_open", call_id: "c1", input: '{"url":"u"}' },
      ctx,
    );
    handleSubagentToolResult(
      { worker_id: "w1", tool: "browser_open", call_id: "c1", output: "ok" },
      ctx,
    );

    const segs = state.segmentsByThread[SUB_TID];
    expect(segs[0]).toMatchObject({
      segType: "tool_call",
      toolName: "browser_open",
      toolCallId: "c1",
      content: '{"url":"u"}',
    });
    expect(segs[1]).toMatchObject({
      segType: "tool_result",
      toolName: "browser_open",
      content: "ok",
    });
  });

  it("writes a repeated tool event for the same call only once", () => {
    const { state, ctx } = createCtx();
    const start = { worker_id: "w1", tool: "text_file", call_id: "c1", input: "{}" };
    const result = { worker_id: "w1", tool: "text_file", call_id: "c1", output: "ok" };
    handleSubagentToolStart(start, ctx);
    handleSubagentToolStart(start, ctx);
    handleSubagentToolResult(result, ctx);
    handleSubagentToolResult(result, ctx);

    const segs = state.segmentsByThread[SUB_TID];
    expect(segs.map((s) => s.segType)).toEqual(["tool_call", "tool_result"]);
  });

  it("isolates segments across different workers", () => {
    const { state, ctx } = createCtx();
    handleSubagentToken({ worker_id: "w1", content: "A" }, ctx);
    handleSubagentToken({ worker_id: "w2", content: "B" }, ctx);
    expect(state.segmentsByThread["subagent-w1"][0].content).toBe("A");
    expect(state.segmentsByThread["subagent-w2"][0].content).toBe("B");
  });
});

describe("handleSubagentDone", () => {
  it("appends final answer and schedules persistence", () => {
    const { state, ctx } = createCtx();
    handleSubagentToolResult(
      { worker_id: "w1", tool: "report_result", call_id: "c9", output: "ack" },
      ctx,
    );
    handleSubagentDone({ worker_id: "w1", answer: "## 结论\n完成" }, ctx);

    const segs = state.segmentsByThread[SUB_TID];
    expect(segs[segs.length - 1]).toMatchObject({
      segType: "assistant_final",
      content: "## 结论\n完成",
    });
    expect(ctx.scheduleSave).toHaveBeenCalledWith(SUB_TID, segs);
  });

  it("still persists when no answer text is present", () => {
    const { ctx } = createCtx();
    handleSubagentToken({ worker_id: "w1", content: "部分输出" }, ctx);
    handleSubagentDone({ worker_id: "w1", success: false }, ctx);
    expect(ctx.scheduleSave).toHaveBeenCalled();
  });
});

describe("handleSubagentTodoUpdate", () => {
  it("keeps one checklist segment in the child thread and leaves the parent alone", () => {
    const { state, ctx } = createCtx();
    const first = [{ id: "t1", content: "读", activeForm: "正在读", status: "in_progress" }];
    const second = [{ id: "t1", content: "读", activeForm: "正在读", status: "completed" }];

    handleSubagentTodoUpdate({ worker_id: "w1", todos: first }, ctx);
    handleSubagentTodoUpdate({ worker_id: "w1", todos: second }, ctx);

    const lists = state.segmentsByThread[SUB_TID].filter((seg) => seg.segType === "todo_list");
    expect(lists).toHaveLength(1);
    expect(lists[0].metadata?.todos).toEqual(second);
    expect(state.segmentsByThread["thread-1"]).toBeUndefined();
  });
});
