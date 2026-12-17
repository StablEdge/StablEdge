import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendAssistantSegment,
  createStreamLocalState,
  type StreamContext,
} from "./streamSegments";
import type { ChatState } from "../chatState";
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
