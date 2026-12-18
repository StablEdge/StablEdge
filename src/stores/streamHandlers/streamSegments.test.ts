import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendAssistantSegment,
  createStreamLocalState,
  type StreamContext,
} from "./streamSegments";
import type { ChatState } from "../chatState";
import { cardVersion, orderedBySequence, orderedForStorage } from "../segmentFacts";
import { appendToolOutput, updateToolArguments } from "./streamToolSegments";
import type { ChatSegment } from "../../entities/chat/types";

function createCtx(initial: ChatSegment[] = []) {
  const state = {
    segmentsByThread: { "thread-1": initial },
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

  return { state, set, ctx };
}

const baseSeg = (overrides: Partial<ChatSegment>): ChatSegment => ({
  id: overrides.id ?? "seg-x",
  threadId: "thread-1",
  turnId: overrides.turnId ?? "turn-a",
  seqNo: overrides.seqNo ?? 1,
  createdAt: 1000,
  role: "assistant",
  segType: "assistant_final",
  content: "",
  ...overrides,
});

describe("createStreamLocalState", () => {
  it("returns empty maps and counters", () => {
    const ls = createStreamLocalState();
    expect(ls.pendingToolCalls.size).toBe(0);
    expect(ls.toolCallCounter).toBe(0);
    expect(ls.toolDeltaStates.size).toBe(0);
    expect(ls.lastActiveToolCallId).toBe("");
  });
});

describe("appendAssistantSegment", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it("纯文本复用卡片标记与排序信息，不改旧快照", () => {
    const first = [baseSeg({ id: "approval", segType: "tool_permission" }), baseSeg({ seqNo: 2 })];
    const { state, ctx } = createCtx(first);
    const version = cardVersion(first);
    expect(orderedForStorage(first)).toBe(true);
    appendAssistantSegment(ctx, "thinking", "思考");
    appendAssistantSegment(ctx, "assistant_final", "答");
    appendAssistantSegment(ctx, "assistant_final", "案");
    const next = state.segmentsByThread[ctx.threadId];
    expect(cardVersion(next)).toBe(version);
    expect(orderedForStorage(next)).toBe(true);
    expect(next.map((s) => s.content)).toEqual(["", "思考", "答案"]);
    expect(first[1].content).toBe("");
  });

  it("审批原位替换空占位时即使段数不变也必须更新卡片标记", () => {
    const first = [baseSeg({})];
    const { state, ctx } = createCtx(first);
    const version = cardVersion(first);
    appendAssistantSegment(ctx, "tool_permission", "");
    const next = state.segmentsByThread[ctx.threadId];
    expect(next).toHaveLength(1);
    expect(next[0].segType).toBe("tool_permission");
    expect(cardVersion(next)).not.toBe(version);
  });

  it("工具位置提示移位时按 id 更新，不改相邻段或旧快照", () => {
    const first = [baseSeg({ id: "q", segType: "ask_question" })];
    const version = cardVersion(first);
    const call = baseSeg({ id: "call", seqNo: 2, segType: "tool_call" });
    const appended = appendToolOutput(first, call);
    const hint = { segmentId: call.id, indexHint: 1 };
    const update = (segment: ChatSegment) => ({ ...segment, content: "args" });
    expect(cardVersion(appended)).toBe(version);
    const updated = updateToolArguments(appended, hint, update);
    if (!updated) throw new Error("missing tool segment");
    expect(cardVersion(updated)).toBe(version);
    expect(updated[1].content).toBe("args");
    const moved = [baseSeg({ id: "earlier", seqNo: 0 }), ...appended];
    const fallback = updateToolArguments(moved, hint, update);
    expect(fallback?.[1]).toBe(first[0]);
    expect(fallback?.[2].content).toBe("args");
    expect(call.content).toBe("");
    expect(updateToolArguments(first, hint, update)).toBeNull();
  });

  it("同序号时间倒置时仍允许按序号二分，追加工具时恢复完整顺序", () => {
    const later = baseSeg({ id: "later", createdAt: 20 });
    const earlier = baseSeg({ id: "earlier", createdAt: 10 });
    const result = baseSeg({ id: "result", seqNo: 2, segType: "tool_result" });
    const input = [later, earlier];
    expect(orderedBySequence(input)).toBe(true);
    expect(orderedForStorage(input)).toBe(false);
    expect(appendToolOutput(input, result)).toEqual([earlier, later, result]);
    expect(orderedBySequence([result, earlier])).toBe(false);
  });

  it("fills an empty placeholder rather than creating a new segment", () => {
    const placeholder = baseSeg({ id: "ph", segType: "assistant_final", content: "" });
    const { state, ctx } = createCtx([placeholder]);

    appendAssistantSegment(ctx, "thinking", "thinking-chunk");

    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0].id).toBe("ph");
    expect(segs[0].segType).toBe("thinking");
    expect(segs[0].content).toBe("thinking-chunk");
  });

  it("merges into the last segment of the same segType (thinking)", () => {
    const existing = baseSeg({ id: "s1", segType: "thinking", content: "first " });
    const { state, ctx } = createCtx([existing]);

    appendAssistantSegment(ctx, "thinking", "second");

    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0].content).toBe("first second");
  });

  it("appends a new segment when last segType differs", () => {
    const existing = baseSeg({ id: "s1", segType: "thinking", content: "thought" });
    const { state, ctx } = createCtx([existing]);

    appendAssistantSegment(ctx, "assistant_final", "final-text");

    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(2);
    expect(segs[1].segType).toBe("assistant_final");
    expect(segs[1].content).toBe("final-text");
  });

  it("does not merge when the last segment carries a toolCallId (tool boundary)", () => {
    const existing = baseSeg({
      id: "s1",
      segType: "assistant_final",
      content: "after-tool",
      toolCallId: "call-1",
    });
    const { state, ctx } = createCtx([existing]);

    appendAssistantSegment(ctx, "assistant_final", "new-text");

    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(2);
    expect(segs[1].content).toBe("new-text");
  });
});
