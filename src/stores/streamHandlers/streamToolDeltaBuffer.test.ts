/**
 * 工具入参合帧回归。
 *
 * 和文本合帧一样，改的是**写入时机**，锁的是不变量：
 * 1. 合帧后的入参与逐帧写入完全一致；
 * 2. 一个窗口只写一次 store（这是省下的成本，也是让 React 嵌套更新计数器有机会
 *    清零的前提——逐帧直写时每 51 帧就抛一次 `Maximum update depth exceeded`，
 *    抛到 `usage` / `tool_start` 这类一次性事件上就直接丢帧）；
 * 3. 任何非 tool_delta 事件到达时缓冲已写入：工具段必须排在其后的文本 / 结果段前面。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEvent, createStreamLocalState, type StreamContext } from "./index";
import { flushStreamText } from "./streamTextBuffer";
import { flushToolDelta, STREAM_TOOL_DELTA_FLUSH_MS } from "./streamToolDeltaBuffer";
import { handleToolDelta } from "./streamTool";
import { scheduleStreamingSave } from "../chatPersistence";

vi.mock("../chatPersistence", () => ({
  scheduleStreamingSave: vi.fn(),
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const TID = "thread-1";
const TURN = "turn-assistant-1";

function createCtx() {
  const state = {
    segmentsByThread: {
      [TID]: [createSegment(TID, TURN, 1, "assistant", "assistant_final", "")],
    },
    statusTextByThread: {},
    activeThreadId: TID,
    streamingByThread: { [TID]: { streamId: "s", turnId: TURN } },
    completedUnreadThreadIds: [],
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const setCalls: number[] = [];
  const ctx: StreamContext = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      const patch = typeof partial === "function" ? partial(state) : partial;
      Object.assign(state, patch);
      setCalls.push(1);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx, setCalls, local: createStreamLocalState() };
}

function segments(state: ChatState): ChatSegment[] {
  return state.segmentsByThread[TID];
}

function toolCall(state: ChatState): ChatSegment | undefined {
  return segments(state).find((s) => s.segType === "tool_call");
}

describe("工具入参合帧", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    flushStreamText(TID);
    flushToolDelta(TID);
  });

  it("一个窗口内的 120 帧 tool_delta 只写一次 store，内容与逐帧一致", () => {
    const { state, ctx, setCalls, local } = createCtx();
    let expected = "";
    for (let i = 0; i < 120; i += 1) {
      const chunk = i === 0 ? '{"command":"' : "x";
      expected += chunk;
      handleStreamEvent(
        {
          type: "tool_delta",
          call_id: "call-1",
          name: i === 0 ? "terminal" : undefined,
          args: chunk,
        },
        ctx,
        local,
      );
    }
    expect(setCalls).toHaveLength(0);
    expect(scheduleStreamingSave).not.toHaveBeenCalled();

    vi.advanceTimersByTime(STREAM_TOOL_DELTA_FLUSH_MS);

    expect(setCalls).toHaveLength(1);
    expect(toolCall(state)).toMatchObject({
      toolCallId: "call-1",
      toolName: "terminal",
      content: expected,
    });
    // 落盘跟着冲刷走，而不是逐帧。
    expect(scheduleStreamingSave).toHaveBeenCalledTimes(1);
  });

  it("跨窗口继续流出时原位更新同一段，不产生重复工具段", () => {
    const { state, ctx, local } = createCtx();
    handleStreamEvent(
      { type: "tool_delta", call_id: "c", name: "terminal", args: "ab" },
      ctx,
      local,
    );
    vi.advanceTimersByTime(STREAM_TOOL_DELTA_FLUSH_MS);
    handleStreamEvent({ type: "tool_delta", call_id: "c", args: "cd" }, ctx, local);
    vi.advanceTimersByTime(STREAM_TOOL_DELTA_FLUSH_MS);

    const calls = segments(state).filter((s) => s.segType === "tool_call");
    expect(calls).toHaveLength(1);
    expect(calls[0].content).toBe("abcd");
  });

  it("tool_start 到达时先写掉缓冲：只落一段，入参完整", () => {
    const { state, ctx, setCalls, local } = createCtx();
    handleStreamEvent(
      { type: "tool_delta", call_id: "c", name: "terminal", args: '{"a":' },
      ctx,
      local,
    );
    handleStreamEvent({ type: "tool_delta", call_id: "c", args: "1}" }, ctx, local);
    expect(setCalls).toHaveLength(0);

    handleStreamEvent(
      { type: "tool_start", call_id: "c", tool: "terminal", input: '{"a":1}' },
      ctx,
      local,
    );

    const calls = segments(state).filter((s) => s.segType === "tool_call");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ toolCallId: "c", content: '{"a":1}' });
    // 之后的定时器不会再补写一次。
    const before = setCalls.length;
    vi.advanceTimersByTime(STREAM_TOOL_DELTA_FLUSH_MS);
    expect(setCalls.length).toBe(before);
  });

  it("文本紧跟工具入参时，工具段排在文本段前面", () => {
    const { state, ctx, local } = createCtx();
    handleStreamEvent({ type: "token", content: "先说" }, ctx, local);
    handleStreamEvent({ type: "tool_delta", call_id: "c", name: "read", args: "{}" }, ctx, local);
    handleStreamEvent({ type: "token", content: "再说" }, ctx, local);
    vi.advanceTimersByTime(STREAM_TOOL_DELTA_FLUSH_MS);

    const types = segments(state).map((s) => `${s.segType}:${s.content}`);
    expect(types).toEqual(["assistant_final:先说", "tool_call:{}", "assistant_final:再说"]);
  });

  it("tool_result / done 到达前缓冲已写入，结果段不会跑到入参段前面", () => {
    const { state, ctx, local } = createCtx();
    handleStreamEvent(
      { type: "tool_delta", call_id: "c", name: "read", args: '{"p":1}' },
      ctx,
      local,
    );
    handleStreamEvent(
      { type: "tool_result", call_id: "c", tool: "read", output: "ok" },
      ctx,
      local,
    );

    const types = segments(state).map((s) => s.segType);
    expect(types.indexOf("tool_call")).toBeGreaterThan(-1);
    expect(types.indexOf("tool_call")).toBeLessThan(types.indexOf("tool_result"));

    handleStreamEvent({ type: "tool_delta", call_id: "d", name: "read", args: "{}" }, ctx, local);
    handleStreamEvent({ type: "done" }, ctx, local);
    expect(segments(state).filter((s) => s.toolCallId === "d")).toHaveLength(1);
  });

  it("immediate 模式（builder 流）逐帧直写", () => {
    const { state, ctx, setCalls, local } = createCtx();
    handleToolDelta({ call_id: "c", name: "read", args: "{" }, ctx, local, { immediate: true });
    handleToolDelta({ call_id: "c", args: "}" }, ctx, local, { immediate: true });
    expect(setCalls).toHaveLength(2);
    expect(toolCall(state)?.content).toBe("{}");
  });
});
