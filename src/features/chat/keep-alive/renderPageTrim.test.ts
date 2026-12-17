import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { installAccountScopeToken } from "../../../platform/accountScope";
import type { ChatSegment } from "../../../entities/chat/types";
import type { ChatState, ThreadRenderPageState } from "../../../stores/chatState";
import { useChatStore } from "../../../stores/chatStore";
import { createSegment } from "../../../stores/renderTurns";
import {
  CHAT_RENDER_PAGE_MAX_BYTES,
  CHAT_RENDER_PAGE_SEGMENT_LIMIT,
  CHAT_RENDER_PAGES_CLOSED_KEEP,
} from "../render-window/constants";
import {
  reclaimIdleRenderPages,
  reclaimRenderPages,
  resetRenderPageTrimForTest,
  touchRenderPage,
} from "./renderPageTrim";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn(() => Promise.resolve()) },
}));
vi.mock("../../../platform/sidecar", () => ({
  sidecarFetch: vi.fn(() => Promise.resolve(null)),
  SidecarNotReadyError: class extends Error {},
}));

const LOADED_PAGES = 3;
const notManaged = () => false;

function segments(threadId: string, count: number, content = "x"): ChatSegment[] {
  return Array.from({ length: count }, (_, index) =>
    createSegment(threadId, `turn-${index}`, index + 1, "assistant", "assistant_final", content),
  );
}

function page(segs: ChatSegment[], extra: Partial<ThreadRenderPageState> = {}) {
  return {
    segments: segs,
    hasMoreBefore: false,
    minSeqNo: segs[0]?.seqNo ?? null,
    maxSeqNo: segs.at(-1)?.seqNo ?? null,
    totalCount: segs.length,
    revision: 3,
    loadingEarlier: false,
    ...extra,
  };
}

function baseState(overrides: Partial<ChatState>): ChatState {
  return {
    ...useChatStore.getState(),
    openTabIds: [],
    activeThreadId: null,
    chatGroups: [],
    segmentsByThread: {},
    streamingByThread: {},
    renderPagesByThread: {},
    messageLoadStatusByThread: {},
    ...overrides,
  } as ChatState;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRenderPageTrimForTest();
  installAccountScopeToken({
    authTenantId: "tenant-a",
    principalKey: "p_test",
    storageTenantKey: "tenant-a",
    storageUserKey: "p_test",
    generation: 1,
  });
});

describe("裁回尾页", () => {
  const scrolled = segments("long", CHAT_RENDER_PAGE_SEGMENT_LIMIT * LOADED_PAGES);

  it("没人看的对话把翻上来的页裁到最后一页，下界和「还有更早」跟着改", () => {
    const state = baseState({
      openTabIds: ["long"],
      renderPagesByThread: { long: page(scrolled) },
    });
    const result = reclaimRenderPages(state, notManaged);
    const trimmed = result?.renderPagesByThread.long;
    const kept = scrolled.slice(-CHAT_RENDER_PAGE_SEGMENT_LIMIT);
    expect(trimmed?.segments).toEqual(kept);
    expect(trimmed).toMatchObject({
      minSeqNo: kept[0].seqNo,
      maxSeqNo: scrolled.at(-1)?.seqNo,
      hasMoreBefore: true,
      totalCount: scrolled.length,
    });
    expect(result?.messageLoadStatusByThread).toBeUndefined();
  });

  it("单段很大时按字节上限裁，至少留一段", () => {
    const big = "y".repeat(CHAT_RENDER_PAGE_MAX_BYTES / 4);
    const state = baseState({
      renderPagesByThread: { big: page(segments("big", CHAT_RENDER_PAGE_SEGMENT_LIMIT + 1, big)) },
      openTabIds: ["big"],
    });
    const kept = reclaimRenderPages(state, notManaged)?.renderPagesByThread.big.segments ?? [];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(4);
    const huge = "z".repeat(CHAT_RENDER_PAGE_MAX_BYTES * 2);
    const single = baseState({
      renderPagesByThread: {
        huge: page(segments("huge", CHAT_RENDER_PAGE_SEGMENT_LIMIT + 1, huge)),
      },
      openTabIds: ["huge"],
    });
    expect(reclaimRenderPages(single, notManaged)?.renderPagesByThread.huge.segments).toHaveLength(
      1,
    );
  });

  it("有视图占用、在流式、正在加载更早、只有一页的都不动", () => {
    const state = baseState({
      openTabIds: ["held", "live", "loading", "short"],
      streamingByThread: { live: { turnId: "t" } } as never,
      renderPagesByThread: {
        held: page(scrolled),
        live: page(scrolled),
        loading: page(scrolled, { loadingEarlier: true }),
        short: page(scrolled.slice(-CHAT_RENDER_PAGE_SEGMENT_LIMIT)),
      },
    });
    expect(reclaimRenderPages(state, (id) => id === "held")).toBeNull();
  });
});

describe("没打开的对话限量保留", () => {
  const extra = 5;
  const closedIds = Array.from(
    { length: CHAT_RENDER_PAGES_CLOSED_KEEP + extra },
    (_, i) => `c${i}`,
  );

  function closedState(overrides: Partial<ChatState> = {}) {
    return baseState({
      renderPagesByThread: Object.fromEntries(closedIds.map((id) => [id, page(segments(id, 2))])),
      messageLoadStatusByThread: Object.fromEntries(closedIds.map((id) => [id, "loaded"])),
      ...overrides,
    });
  }

  it("按最近查看留够上限，其余删页并清加载状态；没被看过的先删", () => {
    // c0..c4 从没看过；其余按编号先后看过，最近看的是最后一个。
    for (const id of closedIds.slice(extra)) touchRenderPage(id);
    const result = reclaimRenderPages(closedState(), notManaged);
    expect(Object.keys(result?.renderPagesByThread ?? {}).sort()).toEqual(
      closedIds.slice(extra).sort(),
    );
    for (const id of closedIds.slice(0, extra)) {
      expect(result?.messageLoadStatusByThread?.[id]).toBeUndefined();
    }
    expect(result?.messageLoadStatusByThread?.[closedIds.at(-1) ?? ""]).toBe("loaded");
  });

  it("任一栏打开着的、有全量段的、在流式的、有视图占用的不删", () => {
    const keep = ["c0", "c1", "c2", "c3", "c4"];
    const cold = keep.map((id) => `cold-${id}`).concat("cold-c5");
    const base = closedState();
    const state = closedState({
      renderPagesByThread: {
        ...base.renderPagesByThread,
        ...Object.fromEntries(cold.map((id) => [id, page(segments(id, 2))])),
      },
      openTabIds: ["c0"],
      activeThreadId: "c1",
      chatGroups: [{ id: "g2", tabIds: ["c2"], activeId: null }],
      segmentsByThread: { c3: segments("c3", 2) },
      streamingByThread: { c4: { turnId: "t" } } as never,
    });
    const result = reclaimRenderPages(state, (id) => id === "c5");
    const left = Object.keys(result?.renderPagesByThread ?? {});
    for (const id of [...keep, "c5"]) expect(left).toContain(id);
    expect(left).toHaveLength(CHAT_RENDER_PAGES_CLOSED_KEEP + keep.length + 1);
  });
});

describe("回收后再打开能还原", () => {
  it("裁掉的部分往上翻时从新下界接着向库取", async () => {
    const all = segments("long", CHAT_RENDER_PAGE_SEGMENT_LIMIT * LOADED_PAGES);
    useChatStore.setState({
      openTabIds: ["long"],
      renderPagesByThread: { long: page(all) },
      streamingByThread: {},
    });
    reclaimIdleRenderPages(notManaged);
    const trimmed = useChatStore.getState().renderPagesByThread.long;
    expect(trimmed.segments).toHaveLength(CHAT_RENDER_PAGE_SEGMENT_LIMIT);

    const earlier = all.slice(-2 * CHAT_RENDER_PAGE_SEGMENT_LIMIT, -CHAT_RENDER_PAGE_SEGMENT_LIMIT);
    invokeCmdMock.mockResolvedValue({
      segmentsJson: JSON.stringify(earlier),
      hasMore: true,
      minSeqNo: earlier[0].seqNo,
      maxSeqNo: earlier.at(-1)?.seqNo,
      totalCount: all.length,
      revision: 3,
    });
    await useChatStore.getState().loadEarlierMessages("long");

    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.THREAD_MESSAGES_LOAD_PAGE,
      expect.objectContaining({
        request: expect.objectContaining({ threadId: "long", beforeSeqNo: trimmed.minSeqNo }),
      }),
    );
    const restored = useChatStore.getState().renderPagesByThread.long.segments;
    expect(restored).toEqual(all.slice(-2 * CHAT_RENDER_PAGE_SEGMENT_LIMIT));
  });
});
