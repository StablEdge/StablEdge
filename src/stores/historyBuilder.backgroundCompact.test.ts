import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../entities/chat/types";
import { useBackgroundCompactStore } from "../features/background-compact/backgroundCompactStore";
import type { ChatState } from "./chatState";
import { buildHistoryFromSegments, buildHistoryFromSegmentsDetailed } from "./historyBuilder";
import {
  handleCompactApplied,
  handleCompactBackgroundStarted,
} from "./streamHandlers/streamBackgroundCompact";
import type { StreamContext } from "./streamHandlers/streamSegments";

vi.mock("../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve()),
}));

const TID = "t1";
const HANDOFF_HEAD = "This conversation was compacted from an earlier, longer exchange. ";

function seg(seqNo: number, overrides: Partial<ChatSegment>): ChatSegment {
  return {
    id: `s${seqNo}`,
    threadId: TID,
    turnId: "turn",
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType: "assistant_final",
    content: `c${seqNo}`,
    ...overrides,
  };
}

const user = (seqNo: number, turnId: string, content: string) =>
  seg(seqNo, { turnId, role: "user", segType: "user", content });
const answer = (seqNo: number, turnId: string, content: string) => seg(seqNo, { turnId, content });

/** 两轮问答 + 一轮工具调用；用作压缩前的完整历史。 */
function conversation(): ChatSegment[] {
  return [
    user(1, "u1", "old question"),
    answer(2, "a1", "old answer"),
    user(3, "u2", "tail question"),
    seg(4, { turnId: "a2", segType: "thinking", content: "think" }),
    seg(5, {
      turnId: "a2",
      segType: "tool_call",
      toolCallId: "call-1",
      toolName: "read",
      content: '{"path":"a"}',
      modelIterationId: "it-1",
    }),
    seg(6, { turnId: "a2", segType: "tool_result", toolCallId: "call-1", content: "file a" }),
    answer(7, "a2", "tail answer"),
  ];
}

function backgroundSummary(seqNo: number, metadata: Record<string, unknown>): ChatSegment {
  return seg(seqNo, {
    id: "sum",
    turnId: "a2",
    segType: "summary",
    content: "summary body",
    metadata: { attachmentsText: "", ...metadata },
  });
}

describe("split at coversThroughSeqNo", () => {
  it("keeps the tail after the covered seqNo and drops the summary itself", () => {
    const history = buildHistoryFromSegments([
      ...conversation(),
      backgroundSummary(8, { coversThroughSeqNo: 2, background: true }),
    ]);
    expect(history[0].content.startsWith(HANDOFF_HEAD)).toBe(true);
    expect(history[0].content.endsWith("summary body")).toBe(true);
    expect(history.map((entry) => entry.content)).toEqual([
      history[0].content,
      "tail question",
      "",
      "file a",
      "tail answer",
    ]);
    expect(history.filter((entry) => entry.content.includes("summary body"))).toHaveLength(1);
    expect(history.some((entry) => entry.content.includes("old"))).toBe(false);
  });

  it("falls back to the summary seqNo when the field is missing or invalid", () => {
    for (const covers of [undefined, "2", 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const history = buildHistoryFromSegments([
        ...conversation(),
        backgroundSummary(8, { coversThroughSeqNo: covers }),
      ]);
      expect(history).toHaveLength(1);
      expect(history[0].content.startsWith(HANDOFF_HEAD)).toBe(true);
    }
  });

  it("legacy synchronous summary still cuts at its own seqNo", () => {
    const history = buildHistoryFromSegments([
      user(1, "u1", "old question"),
      backgroundSummary(2, {}),
      answer(3, "a1", "after"),
    ]);
    expect(history.map((entry) => entry.content.startsWith(HANDOFF_HEAD))).toEqual([true, false]);
    expect(history[1]).toMatchObject({ content: "after", anchor_seq: 3 });
  });
});

describe("anchor_seq", () => {
  it("is the first segment seqNo of every rebuilt entry", () => {
    const history = buildHistoryFromSegments(conversation());
    expect(history.map((entry) => [entry.type, entry.anchor_seq])).toEqual([
      ["human", 1],
      ["ai", 2],
      ["human", 3],
      ["ai", 4],
      ["tool", 6],
      ["ai", 7],
    ]);
  });

  it("an empty thinking segment does not leak its seqNo onto a later entry", () => {
    const history = buildHistoryFromSegments([
      user(1, "u1", "q"),
      seg(2, { turnId: "a1", segType: "thinking", content: "" }),
      answer(3, "a1", "first"),
      seg(4, {
        turnId: "a1",
        segType: "tool_call",
        toolCallId: "call-1",
        toolName: "read",
        content: "{}",
        modelIterationId: "it-1",
      }),
      seg(5, { turnId: "a1", segType: "tool_result", toolCallId: "call-1", content: "r" }),
      seg(6, { turnId: "a1", segType: "thinking", content: "later think" }),
      answer(7, "a1", "second"),
    ]);
    const ai = history.filter((entry) => entry.type === "ai").map((entry) => entry.anchor_seq);
    expect(ai.at(-1)).toBe(6);
    expect(ai).not.toContain(2);
  });

  it("is absent on the summary handoff, attachments and missing-result placeholders", () => {
    const history = buildHistoryFromSegments([
      user(1, "u1", "q"),
      seg(2, {
        turnId: "a1",
        segType: "tool_call",
        toolCallId: "call-x",
        toolName: "read",
        content: "{}",
      }),
      backgroundSummary(3, { coversThroughSeqNo: 0, attachmentsText: "<skills/>" }),
    ]);
    expect(history.slice(0, 2).map((entry) => entry.anchor_seq)).toEqual([undefined, undefined]);
    expect(history[2]).toMatchObject({ type: "human", anchor_seq: 1 });
    expect(history[3]).toMatchObject({ type: "ai", anchor_seq: 2 });
    expect(history[4].type).toBe("tool");
    expect(history[4]).not.toHaveProperty("anchor_seq");
  });

  it("survives budget trimming", () => {
    const longText = "x".repeat(400);
    const segments = [
      user(1, "u1", longText),
      answer(2, "a1", longText),
      user(3, "u2", "short q"),
      answer(4, "a2", "short a"),
    ];
    // contextWindow 换算出的字符预算只够放下最后两条短条目。
    const tinyWindow = 10;
    const result = buildHistoryFromSegmentsDetailed(segments, tinyWindow);
    expect(result.didTrim).toBe(true);
    expect(result.history.slice(1).map((entry) => [entry.content, entry.anchor_seq])).toEqual([
      ["short q", 3],
      ["short a", 4],
    ]);
    expect(result.history[0]).not.toHaveProperty("anchor_seq");
  });
});

describe("background compact end to end", () => {
  beforeEach(() => {
    useBackgroundCompactStore.setState({ byThread: {} });
  });

  it("handler-written summary rebuilds as summary + tail", () => {
    const state = {
      segmentsByThread: { [TID]: conversation() },
      threads: [{ id: TID, title: "t", createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
    } as Partial<ChatState> as ChatState;
    const ctx: StreamContext = {
      threadId: TID,
      assistantTurnId: "a3",
      get: () => state,
      set: (updater) => {
        Object.assign(state, typeof updater === "function" ? updater(state) : updater);
      },
      scheduleSave: vi.fn(),
    };
    const event = { compaction_id: "c-1", cut_anchor: { seq: 3 } };
    handleCompactBackgroundStarted({ ...event, tokens_before: 1, context_window: 1 }, ctx);
    handleCompactApplied(
      { ...event, summary_text: "handler summary", tokens_after: 1, cache_epoch: 2 },
      ctx,
    );

    const segments = state.segmentsByThread[TID];
    const summary = segments.find((segment) => segment.segType === "summary");
    expect(summary?.metadata).toMatchObject({ coversThroughSeqNo: 2, background: true });
    expect(summary?.seqNo).toBeGreaterThan(7);

    const history = buildHistoryFromSegments(segments);
    expect(history[0].content).toContain("handler summary");
    expect(history.slice(1).map((entry) => entry.anchor_seq)).toEqual([3, 4, 6, 7]);
    expect(history.some((entry) => entry.content.includes("old"))).toBe(false);
  });
});
