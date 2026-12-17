import { describe, it, expect } from "vitest";
import {
  legacyMessagesToSegments,
  normalizeLoadedSegments,
  estimateHistoryChars,
  trimHistoryToBudget,
  trimHistoryToBudgetDetailed,
  resolveTrimCacheEpoch,
  historyCharBudget,
  normalizeImageAttachments,
} from "./historyBuilder";
import type { ChatSegment, HistoryEntry, LegacyMessage } from "../entities/chat/types";

function seg(overrides: Partial<ChatSegment>): ChatSegment {
  return {
    id: "s1",
    threadId: "t1",
    turnId: "turn1",
    seqNo: 0,
    createdAt: 1000,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...overrides,
  };
}

describe("legacyMessagesToSegments", () => {
  it("converts user messages", () => {
    const msgs: LegacyMessage[] = [{ id: "m1", role: "user", content: "hi", timestamp: 1000 }];
    const result = legacyMessagesToSegments("t1", msgs);
    expect(result).toHaveLength(1);
    expect(result[0].role).toBe("user");
    expect(result[0].content).toBe("hi");
  });

  it("converts assistant with thinking and tool calls", () => {
    const msgs: LegacyMessage[] = [
      {
        id: "m1",
        role: "assistant",
        content: "done",
        timestamp: 1000,
        thinkingContent: "thinking...",
        toolCalls: [{ tool: "read", input: "{}", output: "ok" }],
      },
    ];
    const result = legacyMessagesToSegments("t1", msgs);
    expect(result.filter((s) => s.segType === "thinking")).toHaveLength(1);
    expect(result.filter((s) => s.segType === "tool_call")).toHaveLength(1);
    expect(result.filter((s) => s.segType === "tool_result")).toHaveLength(1);
    expect(result.filter((s) => s.segType === "assistant_final")).toHaveLength(1);
  });

  it("sorts messages by timestamp", () => {
    const msgs: LegacyMessage[] = [
      { id: "m2", role: "user", content: "second", timestamp: 2000 },
      { id: "m1", role: "user", content: "first", timestamp: 1000 },
    ];
    const result = legacyMessagesToSegments("t1", msgs);
    expect(result[0].content).toBe("first");
    expect(result[1].content).toBe("second");
  });
});

describe("normalizeLoadedSegments", () => {
  it("returns empty for empty input", () => {
    const { segments, migrated } = normalizeLoadedSegments("t1", "[]");
    expect(segments).toEqual([]);
    expect(migrated).toBe(false);
  });

  it("detects existing segments format", () => {
    const existing: ChatSegment[] = [
      seg({ threadId: "t1", turnId: "turn-1", seqNo: 1, segType: "user" }),
    ];
    const { segments, migrated } = normalizeLoadedSegments("t1", JSON.stringify(existing));
    expect(segments).toHaveLength(1);
    expect(migrated).toBe(false);
  });

  it("normalizes persisted image attachments on reload without changing order", () => {
    const existing = [
      seg({
        threadId: "t1",
        turnId: "turn-1",
        seqNo: 1,
        role: "user",
        segType: "user",
        content: "compare",
        metadata: {
          image_attachments: [
            { path: " D:/in/first.png ", name: " first.png ", mimeType: "IMAGE/PNG" },
            { path: "D:/in/second.webp", name: "second.webp", mime_type: "image/webp" },
          ],
        },
      }),
    ];

    const { segments } = normalizeLoadedSegments("t1", JSON.stringify(existing));

    expect(segments[0].metadata?.imageAttachments).toEqual([
      { path: "D:/in/first.png", name: "first.png", mime_type: "image/png" },
      { path: "D:/in/second.webp", name: "second.webp", mime_type: "image/webp" },
    ]);
  });

  it("migrates legacy message format", () => {
    const legacy: LegacyMessage[] = [{ id: "m1", role: "user", content: "hello", timestamp: 1000 }];
    const { segments, migrated } = normalizeLoadedSegments("t1", JSON.stringify(legacy));
    expect(segments).toHaveLength(1);
    expect(migrated).toBe(true);
  });
});

describe("estimateHistoryChars", () => {
  it("counts content length", () => {
    const entries: HistoryEntry[] = [{ type: "human", role: "user", content: "hello" }];
    expect(estimateHistoryChars(entries)).toBe(5);
  });

  it("includes serialized tool call args", () => {
    const entries: HistoryEntry[] = [
      {
        type: "ai",
        role: "assistant",
        content: "",
        tool_calls: [{ id: "tc1", name: "t", args: { key: "value" } }],
      },
    ];
    const chars = estimateHistoryChars(entries);
    expect(chars).toBe(JSON.stringify({ key: "value" }).length);
  });

  it("includes image identity and order in the budget", () => {
    const attachments = normalizeImageAttachments([
      { path: "D:/in/a.png", name: "a.png", mime_type: "image/png" },
      { path: "D:/in/b.png", name: "b.png", mime_type: "image/png" },
    ]);
    const entries: HistoryEntry[] = [
      { type: "human", role: "user", content: "look", image_attachments: attachments },
    ];
    expect(estimateHistoryChars(entries)).toBe("look".length + JSON.stringify(attachments).length);
  });
});

describe("trimHistoryToBudget", () => {
  it("returns history unchanged when under budget", () => {
    const entries: HistoryEntry[] = [{ type: "human", role: "user", content: "short" }];
    expect(trimHistoryToBudget(entries)).toBe(entries);
  });

  it("prepends omission notice when trimmed", () => {
    const bigContent = "x".repeat(500_000);
    const entries: HistoryEntry[] = [
      { type: "human", role: "user", content: bigContent },
      { type: "ai", role: "assistant", content: "small" },
    ];
    const result = trimHistoryToBudget(entries);
    expect(result[0].content).toContain("omitted");
  });

  it("reports structural trim metadata for cache epoch changes", () => {
    const entries: HistoryEntry[] = [
      { type: "human", role: "user", content: "x".repeat(500) },
      { type: "ai", role: "assistant", content: "latest" },
    ];

    const result = trimHistoryToBudgetDetailed(entries, 100);

    expect(result.didTrim).toBe(true);
    expect(result.droppedTurns).toBeGreaterThan(0);
    expect(result.history[0].content).toContain("omitted");
  });

  it("does not report an epoch boundary for append-only history", () => {
    const entries: HistoryEntry[] = [{ type: "human", role: "user", content: "short" }];
    expect(trimHistoryToBudgetDetailed(entries, 100)).toEqual({
      history: entries,
      didTrim: false,
      droppedTurns: 0,
      trimFingerprint: "",
    });
  });

  it("keeps the same fingerprint while the trim boundary is unchanged", () => {
    const base: HistoryEntry[] = [
      { type: "human", role: "user", content: "x".repeat(200) },
      { type: "ai", role: "assistant", content: "old" },
      { type: "human", role: "user", content: "latest" },
    ];
    const first = trimHistoryToBudgetDetailed(base, 40);
    const appendOnly = trimHistoryToBudgetDetailed(
      [...base, { type: "ai", role: "assistant", content: "answer" }],
      40,
    );

    expect(first.didTrim).toBe(true);
    expect(appendOnly.trimFingerprint).toBe(first.trimFingerprint);

    const movedBoundary = trimHistoryToBudgetDetailed(
      [
        ...base,
        { type: "ai", role: "assistant", content: "answer" },
        { type: "human", role: "user", content: "n".repeat(60) },
      ],
      40,
    );
    expect(movedBoundary.trimFingerprint).not.toBe(first.trimFingerprint);
  });

  it("includes dropped image identity and order in the trim fingerprint", () => {
    const makeHistory = (paths: string[]): HistoryEntry[] => [
      {
        type: "human",
        role: "user",
        content: "x".repeat(200),
        image_attachments: paths.map((path) => ({
          path,
          name: path.split("/").pop() || path,
          mime_type: "image/png",
        })),
      },
      { type: "ai", role: "assistant", content: "latest" },
    ];
    const first = trimHistoryToBudgetDetailed(makeHistory(["D:/a.png", "D:/b.png"]), 20);
    const reordered = trimHistoryToBudgetDetailed(makeHistory(["D:/b.png", "D:/a.png"]), 20);

    expect(first.trimFingerprint).not.toBe(reordered.trimFingerprint);
  });

  it("reports trim boundaries without advancing the coordinator-owned epoch", () => {
    const first = resolveTrimCacheEpoch(3, "", "fnv1a:boundary-a");
    const repeated = resolveTrimCacheEpoch(
      first.cacheEpoch,
      "fnv1a:boundary-a",
      "fnv1a:boundary-a",
    );
    const moved = resolveTrimCacheEpoch(
      repeated.cacheEpoch,
      "fnv1a:boundary-a",
      "fnv1a:boundary-b",
    );

    expect(first).toEqual({ cacheEpoch: 3, boundaryChanged: true });
    expect(repeated).toEqual({ cacheEpoch: 3, boundaryChanged: false });
    expect(moved).toEqual({ cacheEpoch: 3, boundaryChanged: true });
  });

  it("respects a custom window-derived budget", () => {
    const entries: HistoryEntry[] = [
      { type: "human", role: "user", content: "x".repeat(500_000) },
      { type: "ai", role: "assistant", content: "small" },
    ];
    // 1M 窗口预算 ~2.96M 字符：500K 字符历史不应被裁剪。
    const result = trimHistoryToBudget(entries, historyCharBudget(1_000_000));
    expect(result).toBe(entries);
  });

  // 跨仓联调 §三 P0：裁剪必须以完整工具回合为原子单元，否则窗口起点落在
  // tool_result 前，上游整请求 400（`unexpected tool_use_id`）。
  it("never leaves a tool result whose call was trimmed away", () => {
    const filler = "x".repeat(300);
    const entries: HistoryEntry[] = [
      { type: "human", role: "user", content: filler },
      {
        type: "ai",
        role: "assistant",
        content: "",
        tool_calls: [{ id: "tc1", name: "read", args: {} }],
      },
      { type: "tool", role: "tool", content: filler, tool_call_id: "tc1" },
      { type: "human", role: "user", content: filler },
      {
        type: "ai",
        role: "assistant",
        content: "",
        tool_calls: [{ id: "tc2", name: "read", args: {} }],
      },
      { type: "tool", role: "tool", content: filler, tool_call_id: "tc2" },
    ];

    for (let budget = 100; budget < 1_800; budget += 61) {
      const result = trimHistoryToBudget(entries, budget);
      const callIds = new Set(
        result.flatMap((entry) => (entry.tool_calls ?? []).map((call) => call.id)),
      );
      const orphans = result
        .filter((entry) => entry.type === "tool")
        .filter((entry) => !entry.tool_call_id || !callIds.has(entry.tool_call_id));
      expect(orphans, `budget=${budget} produced orphan tool results`).toEqual([]);
    }
  });

  it("keeps every parallel result of a surviving call together", () => {
    const filler = "y".repeat(200);
    const ids = ["p1", "p2", "p3"];
    const entries: HistoryEntry[] = [
      { type: "human", role: "user", content: "z".repeat(5_000) },
      {
        type: "ai",
        role: "assistant",
        content: "",
        tool_calls: ids.map((id) => ({ id, name: "read", args: {} })),
      },
      ...ids.map<HistoryEntry>((id) => ({
        type: "tool",
        role: "tool",
        content: filler,
        tool_call_id: id,
      })),
    ];

    const result = trimHistoryToBudget(entries, 1_000);

    expect(result.filter((entry) => entry.type === "tool")).toHaveLength(3);
    expect(result.some((entry) => entry.tool_calls?.length === 3)).toBe(true);
  });

  it("drops an already-orphaned tool result instead of forwarding it", () => {
    const entries: HistoryEntry[] = [
      { type: "tool", role: "tool", content: "stale", tool_call_id: "gone" },
      { type: "human", role: "user", content: "x".repeat(500_000) },
    ];

    const result = trimHistoryToBudget(entries, 1_000);

    expect(result.some((entry) => entry.type === "tool")).toBe(false);
  });
});

describe("historyCharBudget", () => {
  it("falls back to the fixed budget when window is unknown", () => {
    expect(historyCharBudget(undefined)).toBe(400_000);
    expect(historyCharBudget(0)).toBe(400_000);
  });

  it("derives budget from the sidecar autocompact ratio threshold", () => {
    // floor(window × 0.85) tokens × 3 chars/token（与 config.py AUTOCOMPACT_TRIGGER_RATIO 对齐）
    expect(historyCharBudget(1_000_000)).toBe(2_550_000);
    expect(historyCharBudget(200_000)).toBe(510_000);
  });

  it("scales for small windows instead of falling back", () => {
    // 比例口径下小窗口同样按 85% 推导（旧固定 13_000 缓冲会直接回退 400K）。
    expect(historyCharBudget(13_000)).toBe(Math.floor(13_000 * 0.85) * 3);
  });
});
