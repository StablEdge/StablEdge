import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { buildHistoryFromSegmentsDetailed } from "../../../stores/historyAssembly";
import type { ThreadRenderPageState } from "../../../stores/chatState";
import { projectRenderSegments } from "./projectSegments";

function longConversation(): ChatSegment[] {
  return Array.from({ length: 269 }, (_, index) => ({
    id: `segment-${index}`,
    threadId: "long-thread",
    turnId: `turn-${Math.floor(index / 2)}`,
    seqNo: index,
    createdAt: index,
    role: index % 2 === 0 ? "user" : "assistant",
    segType: index % 2 === 0 ? "user" : "assistant_final",
    content: `${index}:${"上下文内容".repeat(460)}`,
  }));
}

describe("long conversation regression", () => {
  it("keeps the 600k context authoritative while projecting only the tail page", () => {
    const canonical = longConversation();
    expect(canonical.reduce((sum, segment) => sum + segment.content.length, 0)).toBeGreaterThan(
      600_000,
    );
    const before = buildHistoryFromSegmentsDetailed(canonical);
    const tail = canonical.slice(-50);
    const page: ThreadRenderPageState = {
      segments: tail,
      hasMoreBefore: true,
      minSeqNo: tail[0]?.seqNo ?? null,
      maxSeqNo: tail.at(-1)?.seqNo ?? null,
      totalCount: canonical.length,
      revision: 1,
      loadingEarlier: false,
    };
    const projected = projectRenderSegments(canonical, page);
    const after = buildHistoryFromSegmentsDetailed(canonical);

    expect(projected).toHaveLength(50);
    expect(after).toEqual(before);
    expect(canonical).toHaveLength(269);
  });
});
