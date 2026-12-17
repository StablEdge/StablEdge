import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import type { ThreadRenderPageState } from "../../../stores/chatState";
import { projectRenderSegments } from "./projectSegments";

function segment(seqNo: number): ChatSegment {
  return {
    id: `segment-${seqNo}`,
    threadId: "thread",
    turnId: `turn-${seqNo}`,
    seqNo,
    createdAt: seqNo,
    role: seqNo % 2 === 0 ? "user" : "assistant",
    segType: seqNo % 2 === 0 ? "user" : "assistant_final",
    content: `content-${seqNo}`,
  };
}

function page(segments: ChatSegment[]): ThreadRenderPageState {
  return {
    segments,
    hasMoreBefore: true,
    minSeqNo: segments[0]?.seqNo ?? null,
    maxSeqNo: segments.at(-1)?.seqNo ?? null,
    totalCount: 250,
    revision: 1,
    loadingEarlier: false,
  };
}

describe("projectRenderSegments", () => {
  it("adds streaming tail without rebuilding the full hydrated history", () => {
    const canonical = Array.from({ length: 251 }, (_, index) => segment(index));
    const tail = canonical.slice(200, 250);
    const projected = projectRenderSegments(canonical, page(tail));
    expect(projected[0]?.seqNo).toBe(200);
    expect(projected.at(-1)?.seqNo).toBe(250);
    expect(projected).toHaveLength(51);
  });

  it("projects a bounded neighborhood for a search hit outside the loaded page", () => {
    const canonical = Array.from({ length: 250 }, (_, index) => segment(index));
    const projected = projectRenderSegments(canonical, page(canonical.slice(200)), "segment-20");
    expect(projected.some((item) => item.id === "segment-20")).toBe(true);
    expect(projected.length).toBeLessThanOrEqual(100);
  });

  it("projects the neighborhood of a plan card addressed by its plan anchor", () => {
    const canonical = Array.from({ length: 250 }, (_, index) => segment(index));
    canonical[30] = { ...canonical[30], segType: "plan", metadata: { plan: { plan_id: "p-30" } } };
    const projected = projectRenderSegments(canonical, page(canonical.slice(200)), "plan:p-30");
    expect(projected.some((item) => item.id === "segment-30")).toBe(true);
  });

  it("keeps every in-memory segment of a subagent thread that has no persisted page", () => {
    const canonical = Array.from({ length: 120 }, (_, index) => segment(index));
    expect(projectRenderSegments(canonical, undefined, undefined, true)).toHaveLength(120);
    const emptyPage = { ...page([]), hasMoreBefore: false, totalCount: 0 };
    expect(projectRenderSegments(canonical, emptyPage, undefined, true)).toHaveLength(120);
    expect(projectRenderSegments(canonical, undefined)).toHaveLength(50);
  });

  it("keeps the whole first round of a thread created in this session", () => {
    // 新建对话的页是空的、没有下界：一轮工具调用多于一页上限时，截尾会把用户消息和
    // agent 开头永久丢掉（没有更早历史可以加载回来）。
    const canonical = Array.from({ length: 80 }, (_, index) => segment(index));
    const freshPage = { ...page([]), hasMoreBefore: false, minSeqNo: null, totalCount: 0 };
    const projected = projectRenderSegments(canonical, freshPage);
    expect(projected).toHaveLength(80);
    expect(projected[0]?.seqNo).toBe(0);
  });

  it("returns the sorted canonical array itself when the page adds nothing", () => {
    const canonical = Array.from({ length: 80 }, (_, index) => segment(index));
    const freshPage = { ...page([]), hasMoreBefore: false, minSeqNo: null, totalCount: 0 };
    expect(projectRenderSegments(canonical, freshPage)).toBe(canonical);
  });

  it("still sorts and dedupes when the canonical array is out of order", () => {
    const canonical = [segment(2), segment(0), segment(1)];
    const freshPage = { ...page([]), hasMoreBefore: false, minSeqNo: null, totalCount: 0 };
    expect(projectRenderSegments(canonical, freshPage).map((item) => item.seqNo)).toEqual([
      0, 1, 2,
    ]);
  });

  it("slices from the page floor the same way for sorted and unsorted history", () => {
    const sorted = Array.from({ length: 251 }, (_, index) => segment(index));
    const shuffled = [...sorted].reverse();
    const tail = sorted.slice(200, 250);
    const fromSorted = projectRenderSegments(sorted, page(tail)).map((item) => item.seqNo);
    const fromShuffled = projectRenderSegments(shuffled, page(tail)).map((item) => item.seqNo);
    expect(fromSorted).toEqual(fromShuffled);
    expect(fromSorted[0]).toBe(200);
  });
});
