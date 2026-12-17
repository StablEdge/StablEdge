import { describe, expect, it, vi } from "vitest";
import {
  handleCompact,
  handleCompactStarted,
  handleCompactFailed,
  handleRecoverableModelFailure,
} from "./streamCompact";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve()),
}));

function createCtx() {
  const state = {
    segmentsByThread: {},
    threads: [
      {
        id: "thread-1",
        title: "test",
        createdAt: 1,
        updatedAt: 1,
        cacheEpoch: 1,
      },
    ],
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

describe("handleCompact", () => {
  it("appends a summary segment with metadata", () => {
    const { state, ctx } = createCtx();
    handleCompact(
      {
        tokens_before: 190_000,
        tokens_after: 4_200,
        messages_compacted: 87,
        summary_text: "Handoff State: ...",
        attachments_text: "<system-reminder>skills</system-reminder>",
        cache_epoch: 2,
      },
      ctx,
    );
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      role: "assistant",
      segType: "summary",
      turnId: "turn-a",
      content: "Handoff State: ...",
      metadata: {
        tokensBefore: 190_000,
        tokensAfter: 4_200,
        messagesCompacted: 87,
        attachmentsText: "<system-reminder>skills</system-reminder>",
        cacheEpoch: 2,
      },
    });
    expect(state.threads[0].cacheEpoch).toBe(2);
  });

  it("uses the authoritative sidecar epoch when it advanced further", () => {
    const { state, ctx } = createCtx();
    handleCompact({ summary_text: "sum", cache_epoch: 5 }, ctx);
    expect(state.threads[0].cacheEpoch).toBe(5);
    expect(state.segmentsByThread["thread-1"][0].metadata).toMatchObject({ cacheEpoch: 5 });
  });

  it("does not bump epoch twice for a duplicate compact event", () => {
    const { state, ctx } = createCtx();
    handleCompact({ summary_text: "same", cache_epoch: 2 }, ctx);
    handleCompact({ summary_text: "same", cache_epoch: 2 }, ctx);
    expect(state.threads[0].cacheEpoch).toBe(2);
    expect(state.segmentsByThread["thread-1"]).toHaveLength(1);
  });

  it("assigns the next seqNo after existing segments", () => {
    const { state, ctx } = createCtx();
    state.segmentsByThread["thread-1"] = [
      {
        id: "s1",
        threadId: "thread-1",
        turnId: "turn-a",
        seqNo: 7,
        createdAt: 1000,
        role: "assistant",
        segType: "assistant_final",
        content: "earlier",
      },
    ];
    handleCompact({ summary_text: "sum", tokens_before: 1, tokens_after: 1, cache_epoch: 2 }, ctx);
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(2);
    expect(segs[1].segType).toBe("summary");
    expect(segs[1].seqNo).toBe(8);
  });

  it("ignores events without summary text", () => {
    const { state, ctx } = createCtx();
    handleCompact({ tokens_before: 10, tokens_after: 5 }, ctx);
    expect(state.segmentsByThread["thread-1"]).toBeUndefined();
  });
});

describe("compact lifecycle (started → done / failed)", () => {
  it("inserts a running compact_status segment on compact_started", () => {
    const { state, ctx } = createCtx();
    handleCompactStarted(
      { tokens_before: 170_000, messages_before: 128, context_window: 200_000 },
      ctx,
    );
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      segType: "compact_status",
      turnId: "turn-a",
      metadata: {
        status: "running",
        tokensBefore: 170_000,
        messagesBefore: 128,
        contextWindow: 200_000,
      },
    });
  });

  it("does not duplicate a running segment on repeated compact_started", () => {
    const { state, ctx } = createCtx();
    handleCompactStarted({ tokens_before: 1 }, ctx);
    handleCompactStarted({ tokens_before: 2 }, ctx);
    expect(state.segmentsByThread["thread-1"]).toHaveLength(1);
  });

  it("marks the running segment failed with reason on compact_failed", () => {
    const { state, ctx } = createCtx();
    handleCompactStarted({ tokens_before: 170_000 }, ctx);
    handleCompactFailed({ reason: "ReadTimeout: read timed out", tokens_before: 170_000 }, ctx);
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0].metadata).toMatchObject({
      status: "failed",
      reason: "ReadTimeout: read timed out",
    });
  });

  it("removes the running segment and appends summary on success", () => {
    const { state, ctx } = createCtx();
    handleCompactStarted({ tokens_before: 170_000, messages_before: 128 }, ctx);
    handleCompact(
      {
        summary_text: "Handoff State: ...",
        tokens_before: 170_000,
        tokens_after: 4_000,
        cache_epoch: 2,
      },
      ctx,
    );
    const segs = state.segmentsByThread["thread-1"];
    expect(segs).toHaveLength(1);
    expect(segs[0].segType).toBe("summary");
    expect(segs[0].content).toBe("Handoff State: ...");
    // 完成态的状态行仍要显示压缩前条数，只能从进行中的状态段接过来。
    expect(segs[0].metadata).toMatchObject({ messagesBefore: 128 });
  });

  it("freezes the done line where the running line was, even if later segments arrived", () => {
    const { state, ctx } = createCtx();
    handleCompactStarted({ tokens_before: 170_000 }, ctx);
    const runningSeqNo = state.segmentsByThread["thread-1"][0].seqNo;
    state.segmentsByThread["thread-1"] = [
      ...state.segmentsByThread["thread-1"],
      {
        id: "later",
        threadId: "thread-1",
        turnId: "turn-a",
        seqNo: runningSeqNo + 1,
        createdAt: Date.now(),
        role: "assistant",
        segType: "assistant_final",
        content: "later output",
      },
    ];
    handleCompact({ summary_text: "sum", cache_epoch: 2 }, ctx);

    const segs = state.segmentsByThread["thread-1"];
    expect(segs.map((seg) => seg.segType)).toEqual(["summary", "assistant_final"]);
    expect(segs[0].seqNo).toBe(runningSeqNo);
  });

  it("ignores compact_failed without a running segment", () => {
    const { state, ctx } = createCtx();
    handleCompactFailed({ reason: "x" }, ctx);
    expect(state.segmentsByThread["thread-1"]).toBeUndefined();
  });

  it("persists recovery separately and preserves the successful summary", () => {
    const { state, ctx } = createCtx();
    handleCompact(
      {
        summary_text: "authoritative handoff",
        tokens_before: 10,
        tokens_after: 2,
        cache_epoch: 2,
      },
      ctx,
    );
    handleRecoverableModelFailure(
      {
        thread_id: "thread-1",
        model_key: "auto",
        source: "agent",
        compacted: true,
        error: { type: "ReadTimeout", message: "模型服务暂时不可用" },
        recommended_actions: ["retry_original", "continue_with_selected_model"],
      },
      ctx,
    );
    const segs = state.segmentsByThread["thread-1"];
    expect(segs.map((seg) => seg.segType)).toEqual(["summary", "recoverable_model_failure"]);
    expect(segs[0].content).toBe("authoritative handoff");
    expect(segs[1].metadata).toMatchObject({
      modelKey: "",
      compacted: true,
      safeMessage: "模型服务暂时不可用",
    });
  });
});
