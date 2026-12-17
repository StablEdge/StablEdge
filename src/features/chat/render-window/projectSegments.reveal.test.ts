import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import type { ThreadRenderPageState } from "../../../stores/chatState";
import { CHAT_RENDER_PAGE_SEGMENT_LIMIT } from "./constants";
import { projectRenderSegments } from "./projectSegments";

const HISTORY = 250;
const PAGE_START = 200;
/** 超过锚点窗口半宽（25 段）的流式新段数。 */
const STREAMED = 30;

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

function range(from: number, to: number): ChatSegment[] {
  return Array.from({ length: to - from }, (_, index) => segment(from + index));
}

function page(segments: ChatSegment[]): ThreadRenderPageState {
  return {
    segments,
    hasMoreBefore: true,
    minSeqNo: segments[0]?.seqNo ?? null,
    maxSeqNo: segments.at(-1)?.seqNo ?? null,
    totalCount: HISTORY,
    revision: 1,
    loadingEarlier: false,
  };
}

function expectUniqueSorted(projected: ChatSegment[]) {
  const ids = projected.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  const seqNos = projected.map((item) => item.seqNo);
  expect(seqNos).toEqual([...seqNos].sort((left, right) => left - right));
}

describe("projectRenderSegments with a reveal anchor", () => {
  it("keeps the newest streamed segment when more than half a page follows the anchor", () => {
    const canonical = range(0, HISTORY + STREAMED);
    const anchor = PAGE_START + CHAT_RENDER_PAGE_SEGMENT_LIMIT / 2;
    const projected = projectRenderSegments(
      canonical,
      page(range(PAGE_START, HISTORY)),
      `segment-${anchor}`,
    );
    expect(projected.at(-1)?.id).toBe(`segment-${HISTORY + STREAMED - 1}`);
    expect(projected.some((item) => item.id === `segment-${anchor}`)).toBe(true);
    expectUniqueSorted(projected);
  });

  it("unions an early anchor's neighborhood with the streaming tail without duplicates", () => {
    const canonical = range(0, HISTORY + STREAMED);
    const anchor = 20;
    const projected = projectRenderSegments(
      canonical,
      page(range(PAGE_START, HISTORY)),
      `segment-${anchor}`,
    );
    expect(projected.some((item) => item.id === `segment-${anchor}`)).toBe(true);
    expect(projected.at(-1)?.id).toBe(`segment-${HISTORY + STREAMED - 1}`);
    // 断档处既不补齐中间历史，也不重复：锚点附近之后直接接上尾部。
    expect(projected.some((item) => item.seqNo === PAGE_START - 1)).toBe(false);
    expectUniqueSorted(projected);
  });

  it("does not duplicate segments when the anchor neighborhood overlaps the tail", () => {
    const canonical = range(0, HISTORY);
    const projected = projectRenderSegments(
      canonical,
      page(range(PAGE_START, HISTORY)),
      `segment-${PAGE_START + 1}`,
    );
    expectUniqueSorted(projected);
    expect(projected[0]?.seqNo).toBe(PAGE_START + 1 - CHAT_RENDER_PAGE_SEGMENT_LIMIT / 2);
    expect(projected.at(-1)?.seqNo).toBe(HISTORY - 1);
  });
});
