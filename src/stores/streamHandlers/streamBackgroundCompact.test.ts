import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { useBackgroundCompactStore } from "../../features/background-compact/backgroundCompactStore";
import { resolveCoversThroughSeqNo } from "../../features/background-compact/compactAnchor";
import type { ChatState } from "../chatState";
import {
  handleCompactApplied,
  handleCompactBackgroundStarted,
  handleCompactDiscarded,
} from "./streamBackgroundCompact";
import { handleCompactStarted } from "./streamCompact";
import type { StreamContext } from "./streamSegments";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve()),
}));

const TID = "thread-1";
const ITERATION = "stream-1:model-iteration:2";

function seg(seqNo: number, extra: Partial<ChatSegment> = {}): ChatSegment {
  return {
    id: `s${seqNo}`,
    threadId: TID,
    turnId: "turn-a",
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType: "assistant_final",
    content: `c${seqNo}`,
    ...extra,
  } as ChatSegment;
}

function createCtx(segments: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: segments },
    threads: [{ id: TID, title: "t", createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
  } as Partial<ChatState> as ChatState;
  const ctx: StreamContext = {
    threadId: TID,
    assistantTurnId: "turn-a",
    get: () => state,
    set: (updater) => {
      Object.assign(state, typeof updater === "function" ? updater(state) : updater);
    },
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

const STARTED = {
  compaction_id: "compaction-1",
  cut_anchor: { seq: 3 },
  tokens_before: 170_000,
  context_window: 200_000,
};
const APPLIED = {
  compaction_id: "compaction-1",
  cut_anchor: { seq: 3 },
  summary_text: "摘要",
  tokens_before: 170_000,
  tokens_after: 40_000,
  messages_compacted: 4,
  cache_epoch: 2,
};

const summaries = (state: ChatState) =>
  state.segmentsByThread[TID].filter((segment) => segment.segType === "summary");

beforeEach(() => {
  useBackgroundCompactStore.setState({ byThread: {} });
});

describe("resolveCoversThroughSeqNo", () => {
  const segments = [seg(1), seg(2), seg(3, { modelIterationId: ITERATION }), seg(4)];

  it("maps a history seq anchor to the seqNo just before it", () => {
    expect(resolveCoversThroughSeqNo(segments, { seq: 3 })).toBe(2);
  });

  it("maps a model iteration anchor to the seqNo before its first segment", () => {
    expect(resolveCoversThroughSeqNo(segments, { model_iteration_id: ITERATION })).toBe(2);
  });

  it("returns null when the anchor is missing, unknown or has nothing before it", () => {
    expect(resolveCoversThroughSeqNo(segments, undefined)).toBeNull();
    expect(resolveCoversThroughSeqNo(segments, { seq: 99 })).toBeNull();
    expect(resolveCoversThroughSeqNo(segments, { model_iteration_id: "gone" })).toBeNull();
    expect(resolveCoversThroughSeqNo(segments, { seq: 1 })).toBeNull();
  });
});

describe("background compact stream handlers", () => {
  it("started stashes the cut without inserting a compact_status card", () => {
    const { state, ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactBackgroundStarted(STARTED, ctx);
    expect(state.segmentsByThread[TID].some((s) => s.segType === "compact_status")).toBe(false);
    expect(useBackgroundCompactStore.getState().byThread[TID]).toMatchObject({
      compactionId: "compaction-1",
      coversThroughSeqNo: 2,
    });
  });

  it("started does not stash when the anchor cannot be mapped", () => {
    const { ctx } = createCtx([seg(1), seg(2)]);
    handleCompactBackgroundStarted({ ...STARTED, cut_anchor: { seq: 99 } }, ctx);
    expect(useBackgroundCompactStore.getState().byThread[TID]).toBeUndefined();
  });

  it("applied writes a background summary that keeps the tail", () => {
    const { state, ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactBackgroundStarted(STARTED, ctx);
    handleCompactApplied(APPLIED, ctx);
    expect(summaries(state)).toHaveLength(1);
    expect(summaries(state)[0].metadata).toMatchObject({ coversThroughSeqNo: 2, background: true });
    expect(summaries(state)[0].metadata).not.toHaveProperty("messagesRetained");
    expect(useBackgroundCompactStore.getState().byThread[TID]).toBeUndefined();
  });

  it("applied records how many tail messages were kept", () => {
    const { state, ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactApplied({ ...APPLIED, messages_retained: 5 }, ctx);
    expect(summaries(state)[0].metadata).toMatchObject({ messagesRetained: 5 });
  });

  it("applied still lands when a covered segment was rewritten in place (plan todo, retract)", () => {
    const { state, ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactBackgroundStarted(STARTED, ctx);
    state.segmentsByThread[TID] = [seg(1), seg(2, { content: "plan advanced" }), seg(3), seg(4)];
    handleCompactApplied(APPLIED, ctx);
    expect(summaries(state)).toHaveLength(1);
    expect(summaries(state)[0].metadata).toMatchObject({ coversThroughSeqNo: 2 });
  });

  it("applied without a stash maps the frame's own cut anchor", () => {
    const { state, ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactApplied(APPLIED, ctx);
    expect(summaries(state)).toHaveLength(1);
    expect(summaries(state)[0].metadata).toMatchObject({ coversThroughSeqNo: 2 });
  });

  it("applied is dropped when neither the frame nor a stash locates the cut", () => {
    const { state, ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactApplied({ ...APPLIED, cut_anchor: undefined }, ctx);
    expect(summaries(state)).toHaveLength(0);
  });

  it("applied without compaction_id neither writes nor clears another pending task", () => {
    const { state, ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactBackgroundStarted(STARTED, ctx);
    handleCompactApplied({ ...APPLIED, compaction_id: "" }, ctx);
    expect(summaries(state)).toHaveLength(0);
    expect(useBackgroundCompactStore.getState().byThread[TID]).toBeDefined();
  });

  it("discarded clears only the matching stash", () => {
    const { ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactBackgroundStarted(STARTED, ctx);
    handleCompactDiscarded({ compaction_id: "compaction-old", reason: "cancelled" }, ctx);
    expect(useBackgroundCompactStore.getState().byThread[TID]).toBeDefined();
    handleCompactDiscarded({ reason: "cancelled" }, ctx);
    expect(useBackgroundCompactStore.getState().byThread[TID]).toBeDefined();
    handleCompactDiscarded({ compaction_id: "compaction-1", reason: "prefix_changed" }, ctx);
    expect(useBackgroundCompactStore.getState().byThread[TID]).toBeUndefined();
  });

  it("falling back to a synchronous compact clears the background row", () => {
    const { ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactBackgroundStarted(STARTED, ctx);
    handleCompactStarted({ tokens_before: 190_000 }, ctx);
    expect(useBackgroundCompactStore.getState().byThread[TID]).toBeUndefined();
  });

  it("hard-line cut compaction: compact_started then compact_applied leaves one finished card", () => {
    const { state, ctx } = createCtx([seg(1), seg(2), seg(3)]);
    handleCompactStarted(
      { tokens_before: 68_500, messages_before: 3, context_window: 80_000 },
      ctx,
    );
    const running = state.segmentsByThread[TID].filter((s) => s.segType === "compact_status");
    expect(running).toHaveLength(1);
    handleCompactApplied({ ...APPLIED, tokens_before: 68_500, tokens_after: 30_000 }, ctx);
    const segments = state.segmentsByThread[TID];
    expect(segments.some((s) => s.segType === "compact_status")).toBe(false);
    expect(summaries(state)).toHaveLength(1);
    expect(summaries(state)[0].seqNo).toBe(running[0].seqNo);
    expect(summaries(state)[0].metadata).toMatchObject({ coversThroughSeqNo: 2, background: true });
  });
});
