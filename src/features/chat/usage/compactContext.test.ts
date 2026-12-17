import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import type { ChatState, ThreadRenderPageState } from "../../../stores/chatState";
import { threadHasCompactableTurns } from "./compactContext";

const THREAD = "t1";

function seg(seqNo: number, role: string, segType: string): ChatSegment {
  return { id: `s${seqNo}`, seqNo, role, segType } as unknown as ChatSegment;
}

function page(segments: ChatSegment[], hasMoreBefore: boolean): ThreadRenderPageState {
  return {
    segments,
    hasMoreBefore,
    minSeqNo: segments[0]?.seqNo ?? null,
    maxSeqNo: segments.at(-1)?.seqNo ?? null,
    totalCount: segments.length,
    revision: 1,
    loadingEarlier: false,
  };
}

function state(partial: Partial<ChatState>): ChatState {
  return {
    segmentsByThread: {},
    hydratedRevisionByThread: {},
    renderPagesByThread: {},
    ...partial,
  } as ChatState;
}

describe("threadHasCompactableTurns", () => {
  it("已完整水合时按全量段判断", () => {
    const s = state({
      segmentsByThread: { [THREAD]: [seg(1, "user", "user"), seg(2, "assistant", "summary")] },
      hydratedRevisionByThread: { [THREAD]: 1 },
      renderPagesByThread: { [THREAD]: page([seg(3, "user", "user")], false) },
    });
    expect(threadHasCompactableTurns(s, THREAD)).toBe(false);
  });

  it("只分页加载了尾部时，尾页里有用户段即可压缩（回归：按钮曾一直置灰）", () => {
    const s = state({
      renderPagesByThread: {
        [THREAD]: page([seg(171, "assistant", "tool_call"), seg(200, "user", "user")], true),
      },
    });
    expect(threadHasCompactableTurns(s, THREAD)).toBe(true);
  });

  it("尾页里摘要之后没有用户段时不可压缩", () => {
    const s = state({
      renderPagesByThread: {
        [THREAD]: page([seg(10, "user", "user"), seg(11, "assistant", "summary")], true),
      },
    });
    expect(threadHasCompactableTurns(s, THREAD)).toBe(false);
  });

  it("尾页没有用户段也没有摘要、但更早还有段时按可压处理", () => {
    const s = state({
      renderPagesByThread: { [THREAD]: page([seg(300, "assistant", "tool_call")], true) },
    });
    expect(threadHasCompactableTurns(s, THREAD)).toBe(true);
    const whole = state({
      renderPagesByThread: { [THREAD]: page([seg(1, "assistant", "tool_call")], false) },
    });
    expect(threadHasCompactableTurns(whole, THREAD)).toBe(false);
  });

  it("后台摘要只覆盖到 coversThroughSeqNo，其后保留的用户段仍可压缩", () => {
    const summary = {
      ...seg(30, "assistant", "summary"),
      metadata: { coversThroughSeqNo: 10 },
    } as unknown as ChatSegment;
    const tail = [seg(5, "user", "user"), seg(12, "user", "user"), seg(20, "assistant", "text")];
    const hydrated = state({
      segmentsByThread: { [THREAD]: [...tail, summary] },
      hydratedRevisionByThread: { [THREAD]: 1 },
    });
    expect(threadHasCompactableTurns(hydrated, THREAD)).toBe(true);
    const coveredOnly = state({
      segmentsByThread: { [THREAD]: [seg(5, "user", "user"), summary] },
      hydratedRevisionByThread: { [THREAD]: 1 },
    });
    expect(threadHasCompactableTurns(coveredOnly, THREAD)).toBe(false);
  });

  it("尾页只含后台摘要、其保留尾部早于页首时按可压处理", () => {
    const summary = {
      ...seg(30, "assistant", "summary"),
      metadata: { coversThroughSeqNo: 10 },
    } as unknown as ChatSegment;
    const s = state({
      renderPagesByThread: { [THREAD]: page([seg(25, "assistant", "text"), summary], true) },
    });
    expect(threadHasCompactableTurns(s, THREAD)).toBe(true);
  });

  it("什么都没加载时不可压缩", () => {
    expect(threadHasCompactableTurns(state({}), THREAD)).toBe(false);
  });
});
