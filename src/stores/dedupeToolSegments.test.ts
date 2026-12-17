import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../entities/chat/types";
import { dedupeToolSegments } from "./dedupeToolSegments";
import { normalizeLoadedSegments } from "./historyLegacy";

function seg(seqNo: number, segType: string, content: string, toolCallId?: string): ChatSegment {
  return {
    id: `seg-sub-${seqNo}`,
    threadId: "subagent-w1",
    turnId: "turn-1",
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType,
    content,
    ...(toolCallId ? { toolCallId, toolName: "text_file" } : {}),
  } as ChatSegment;
}

describe("dedupeToolSegments", () => {
  it("drops byte-identical duplicate tool segments written by old subagent runs", () => {
    const segments = [
      seg(1, "tool_call", "{}", "c1"),
      seg(2, "tool_call", "{}", "c1"),
      seg(3, "tool_result", "ok", "c1"),
      seg(4, "tool_result", "ok", "c1"),
      seg(5, "assistant_final", "done"),
    ];
    expect(dedupeToolSegments(segments).map((s) => s.seqNo)).toEqual([1, 3, 5]);
  });

  it("keeps duplicates whose content differs", () => {
    const segments = [seg(1, "tool_result", "a", "c1"), seg(2, "tool_result", "b", "c1")];
    expect(dedupeToolSegments(segments)).toHaveLength(2);
  });

  it("returns the same array when nothing is duplicated", () => {
    const segments = [seg(1, "tool_call", "{}", "c1"), seg(2, "tool_result", "ok", "c1")];
    expect(dedupeToolSegments(segments)).toBe(segments);
  });

  it("dedupes on load without touching other segment types", () => {
    const raw = JSON.stringify([
      seg(1, "thinking", "same"),
      seg(2, "thinking", "same"),
      seg(3, "tool_result", "ok", "c1"),
      seg(4, "tool_result", "ok", "c1"),
    ]);
    const { segments } = normalizeLoadedSegments("subagent-w1", raw);
    expect(segments.map((s) => s.seqNo)).toEqual([1, 2, 3]);
  });
});
