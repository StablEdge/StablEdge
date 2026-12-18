/**
 * 文本合帧回归。
 *
 * 合帧是性能改动，但它改的是**写入时机**，所以真正要锁的是不变量：
 * 1. 合帧后的内容与逐帧写入完全一致（append 可结合）；
 * 2. 非文本事件到达时缓冲已写入 —— 否则文本会排到工具/审批 segment 之后；
 * 3. 一次窗口只写一次 store（这才是省下的成本）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEvent, createStreamLocalState, type StreamContext } from "./index";
import { flushStreamText, STREAM_TEXT_FLUSH_MS } from "./streamTextBuffer";

vi.mock("../chatPersistence", () => ({
  scheduleStreamingSave: vi.fn(),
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

describe("流式文本合帧", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    flushStreamText(TID);
  });

  it("合帧后的文本与逐帧写入一致，且一个窗口只写一次 store", () => {
    const { state, ctx, setCalls, local } = createCtx();

    for (const chunk of ["你", "好", "世", "界"]) {
      handleStreamEvent({ type: "token", content: chunk }, ctx, local);
    }
    expect(setCalls).toHaveLength(0); // 窗口内不写 store

    vi.advanceTimersByTime(STREAM_TEXT_FLUSH_MS);

    expect(setCalls).toHaveLength(1);
    expect(segments(state)).toHaveLength(1);
    expect(segments(state)[0].content).toBe("你好世界");
  });

  it("thinking 与 token 交替时按到达顺序分段，一个窗口仅发布一次", () => {
    const { state, ctx, local, setCalls } = createCtx();
    const original = segments(state);

    handleStreamEvent({ type: "thinking", content: "想一" }, ctx, local);
    handleStreamEvent({ type: "thinking", content: "想二" }, ctx, local);
    handleStreamEvent({ type: "token", content: "答一" }, ctx, local);
    vi.advanceTimersByTime(STREAM_TEXT_FLUSH_MS);

    expect(setCalls).toHaveLength(1);
    expect(original).toHaveLength(1);
    expect(original[0]).toMatchObject({ segType: "assistant_final", content: "" });
    const segs = segments(state);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ segType: "thinking", content: "想一想二" });
    expect(segs[1]).toMatchObject({ segType: "assistant_final", content: "答一" });
  });

  it("非文本事件到达时先冲刷缓冲，文本不会排到工具段之后", () => {
    const { state, ctx, local } = createCtx();

    handleStreamEvent({ type: "token", content: "先说这句" }, ctx, local);
    // 不推进定时器：工具事件必须自己把缓冲带出来。
    handleStreamEvent({ type: "tool_start", name: "read", input: "{}" }, ctx, local);

    const segs = segments(state);
    expect(segs[0]).toMatchObject({ segType: "assistant_final", content: "先说这句" });
    expect(segs.some((s) => s.segType === "tool_call")).toBe(true);
    expect(segs.findIndex((s) => s.segType === "tool_call")).toBeGreaterThan(0);
  });

  it("不同模型迭代的正文不并进同一段", () => {
    const { state, ctx, local } = createCtx();

    handleStreamEvent({ type: "token", content: "甲", model_iteration_id: "it-1" }, ctx, local);
    handleStreamEvent({ type: "token", content: "乙", model_iteration_id: "it-2" }, ctx, local);
    vi.advanceTimersByTime(STREAM_TEXT_FLUSH_MS);

    expect(segments(state).map((s) => [s.content, s.modelIterationId])).toEqual([
      ["甲", "it-1"],
      ["乙", "it-2"],
    ]);
  });

  it("token_retract 撤回被驳回迭代的正文与思考，下一次迭代接着占位段写", () => {
    const { state, ctx, local } = createCtx();

    handleStreamEvent({ type: "thinking", content: "想", model_iteration_id: "it-2" }, ctx, local);
    handleStreamEvent(
      { type: "token", content: "虚假的成功", model_iteration_id: "it-2" },
      ctx,
      local,
    );
    // 窗口未到：撤回必须先把缓冲写出再删，否则残留文本会在之后落进新段。
    handleStreamEvent({ type: "token_retract", model_iteration_id: "it-2" }, ctx, local);
    handleStreamEvent(
      { type: "token", content: "真实结果", model_iteration_id: "it-3" },
      ctx,
      local,
    );
    vi.advanceTimersByTime(STREAM_TEXT_FLUSH_MS);

    const visible = segments(state).filter((s) => s.content);
    expect(visible).toHaveLength(1);
    expect(visible[0]).toMatchObject({
      segType: "assistant_final",
      content: "真实结果",
      modelIterationId: "it-3",
    });
    expect(segments(state).some((s) => s.segType === "thinking")).toBe(false);
  });

  it("token_retract 不动其它迭代与工具段", () => {
    const { state, ctx, local } = createCtx();

    handleStreamEvent(
      { type: "token", content: "先读一下", model_iteration_id: "it-1" },
      ctx,
      local,
    );
    handleStreamEvent(
      { type: "tool_start", tool: "read", call_id: "c1", input: "{}", model_iteration_id: "it-1" },
      ctx,
      local,
    );
    handleStreamEvent({ type: "token", content: "被驳回", model_iteration_id: "it-2" }, ctx, local);
    handleStreamEvent({ type: "token_retract", model_iteration_id: "it-2" }, ctx, local);

    const segs = segments(state);
    expect(segs.find((s) => s.content === "先读一下")).toBeDefined();
    expect(segs.some((s) => s.segType === "tool_call")).toBe(true);
    expect(segs.some((s) => s.content === "被驳回")).toBe(false);
  });

  it("done 帧前缓冲已写入，收尾不会丢掉最后一个窗口的文本", () => {
    const { state, ctx, local } = createCtx();

    handleStreamEvent({ type: "token", content: "最后一句" }, ctx, local);
    handleStreamEvent({ type: "done" }, ctx, local);

    expect(segments(state)[0].content).toBe("最后一句");
  });
});
