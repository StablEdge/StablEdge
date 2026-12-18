// @vitest-environment jsdom
/**
 * 通知点击 → 从库里分页打开的历史对话 → 定位到旧段落之后继续聊：
 * 最新段必须挂载、贴底不被重复锁住、兜底清除生效（复现 0.4.5 点通知后对话被锁定）。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ChatSegment } from "../../entities/chat/types";
import { ChatMessageList } from "../../components/Chat/ChatMessageList";
import { useChatScroll } from "../../components/Chat/useChatScroll";
import { buildRenderTurns, useChatStore } from "../../stores/chatStore";
import { lastUserTurnId } from "../chat/render-window/useQuestionJump";
import { trimLeadingPartialRound } from "../chat/render-window/usePagedTurns";
import { useThreadRenderProjection } from "../chat/render-window/useThreadRenderProjection";
import { FIND_REVEAL_MAX_FRAMES } from "../conversation-find/constants";
import { useConversationFindStore } from "../conversation-find/conversationFindStore";
import { pendingReveal } from "../conversation-find/pendingReveal";
import { useConversationFindReveal } from "../conversation-find/useConversationFindReveal";
import { dismissTurnNotices } from "../chat/turnNotices";
import { revealNotificationTarget } from "./useDesktopNotificationActivation";

vi.mock("../../stores/uiPreferencesStore", () => {
  const state = { values: {} as Record<string, string>, loaded: false };
  const useUiPreferences = (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector(state) : state;
  useUiPreferences.subscribe = () => () => {};
  useUiPreferences.getState = () => state;
  return { useUiPreferences };
});
vi.mock("../../components/editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: Object.assign(() => undefined, { getState: () => ({}) }),
}));

const THREAD = "thread-notify";
const HISTORY = 250;
const PAGE_START = 200;
const STREAMED = 30;
/** 问题卡 / 全局搜索跳到的早期段落（在渲染页下界之前）。 */
const EARLY_ANCHOR_SEQ = 21;
/** 「任务完成」通知的锚点：最后一轮的助手正文。 */
const DONE_ANCHOR_SEQ = HISTORY - 1;
const VIEWPORT_PX = 500;
const CONTENT_PX = 5000;
const noop = () => {};

function segment(seqNo: number): ChatSegment {
  const user = seqNo % 2 === 0;
  const round = Math.floor(seqNo / 2);
  return {
    id: `seg-${seqNo}`,
    threadId: THREAD,
    turnId: user ? `u${round}` : `a${round}`,
    seqNo,
    createdAt: seqNo,
    role: user ? "user" : "assistant",
    segType: user ? "user" : "assistant_final",
    content: `content ${seqNo}`,
  };
}

function range(from: number, to: number): ChatSegment[] {
  return Array.from({ length: to - from }, (_, index) => segment(from + index));
}

/** 最后一轮助手继续流式输出的新段（不产生新用户轮）。 */
function streamed(from: number, to: number): ChatSegment[] {
  const lastAssistantTurn = segment(HISTORY - 1).turnId;
  return range(from, to).map((item) => ({
    ...item,
    turnId: lastAssistantTurn,
    role: "assistant",
    segType: "assistant_final",
  }));
}

const lockSpy = vi.fn();
const scrollIntoView = vi.fn();
const scrollTops = new WeakMap<Element, number>();

function Harness({ active }: { active: boolean }) {
  const { segments, renderPage, revealRequest } = useThreadRenderProjection(THREAD, active);
  const turns = useMemo(
    () =>
      trimLeadingPartialRound(
        buildRenderTurns(segments),
        Boolean(renderPage?.hasMoreBefore),
        revealRequest?.segmentId,
      ),
    [renderPage?.hasMoreBefore, revealRequest?.segmentId, segments],
  );
  const scroll = useChatScroll({
    enabled: active,
    contentVersion: [turns],
    isStreaming: false,
    latestUserTurnId: lastUserTurnId(turns),
  });
  const lock = () => {
    lockSpy();
    scroll.lockAutoScroll();
  };
  useConversationFindReveal(active, THREAD, scroll.scrollContainerRef, turns, lock);
  return (
    <ChatMessageList
      compact={false}
      turns={turns}
      isStreaming={false}
      currentStreamingTurnId={null}
      threadId={THREAD}
      hasMoreHistory
      onLoadMoreHistory={noop}
      scrollContainerRef={scroll.scrollContainerRef}
      contentWrapRef={scroll.contentWrapRef}
      messagesEndRef={scroll.messagesEndRef}
      showScrollBtn
      resumeAutoScroll={scroll.resumeAutoScroll}
      onFillInput={noop}
      onQuoteMessage={noop}
      onExecutePlan={noop}
      onRevisePlan={noop}
    />
  );
}

function container(): HTMLElement {
  return screen.getByTestId("history-sentinel").closest<HTMLElement>(".overflow-y-auto")!;
}

/** 同一轮的连续正文段会合并成一块输出，按正文文字判断该段是否已挂载。 */
function mounted(seqNo: number): boolean {
  return new RegExp(`content ${seqNo}(?!\\d)`).test(document.body.textContent ?? "");
}

function append(extra: ChatSegment[]) {
  act(() =>
    useChatStore.setState((s) => ({
      segmentsByThread: {
        ...s.segmentsByThread,
        [THREAD]: [...(s.segmentsByThread[THREAD] ?? []), ...extra],
      },
    })),
  );
}

async function frames() {
  for (let index = 0; index < FIND_REVEAL_MAX_FRAMES; index += 1) {
    await act(async () => {
      // setup.ts 用零延时定时器模拟动画帧，逐帧推进，避免并发下等待墙钟超时。
      vi.advanceTimersByTime(1);
    });
  }
}

function openFromNotification(anchorSeq: number) {
  act(() =>
    revealNotificationTarget(
      { kind: "thread", thread_id: THREAD, segment_id: `seg-${anchorSeq}` },
      noop,
    ),
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(CONTENT_PX);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(VIEWPORT_PX);
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      scrollTops.set(this, value);
    },
  });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  lockSpy.mockReset();
  scrollIntoView.mockReset();
  HTMLElement.prototype.scrollIntoView = scrollIntoView as unknown as HTMLElement["scrollIntoView"];
  useConversationFindStore.setState({ byThread: {}, revealByThread: {} });
  const pageSegments = range(PAGE_START, HISTORY);
  useChatStore.setState({
    switchThread: vi.fn() as never,
    segmentsByThread: { [THREAD]: range(0, HISTORY) },
    renderPagesByThread: {
      [THREAD]: {
        segments: pageSegments,
        hasMoreBefore: true,
        minSeqNo: PAGE_START,
        maxSeqNo: HISTORY - 1,
        totalCount: HISTORY,
        revision: 1,
        loadingEarlier: false,
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("notification reveal on a paged history thread", () => {
  it("keeps rendering the newest segments and does not re-lock auto scroll", async () => {
    const view = render(<Harness active />);
    openFromNotification(DONE_ANCHOR_SEQ);
    await frames();
    expect(mounted(DONE_ANCHOR_SEQ)).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(lockSpy).toHaveBeenCalledTimes(1);
    expect(pendingReveal(useConversationFindStore.getState().revealByThread[THREAD])).toBe(
      undefined,
    );

    // 用户自己滚回底部（scroll 事件解锁），助手在最后一轮里又流式输出 30 段。
    const box = container();
    act(() => {
      box.scrollTop = CONTENT_PX - VIEWPORT_PX;
      fireEvent.scroll(box);
    });
    append(streamed(HISTORY, HISTORY + STREAMED));
    await frames();
    expect(useConversationFindStore.getState().revealByThread[THREAD]?.consumed).toBe(true);
    expect(mounted(DONE_ANCHOR_SEQ)).toBe(true);
    expect(mounted(HISTORY + STREAMED - 1)).toBe(true);

    // 切出再切入：不再定位、不再锁住贴底，跟流时照常贴到底。
    view.rerender(<Harness active={false} />);
    await frames();
    // 隐藏期间容器读到的是 0；切回时应按「仍在跟流」重新贴底。
    scrollTops.set(box, 0);
    view.rerender(<Harness active />);
    await frames();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(lockSpy).toHaveBeenCalledTimes(1);
    expect(container().scrollTop).toBe(CONTENT_PX - VIEWPORT_PX);
  });

  it("连续后台送达保留早期定位段，不重复定位；本人再发才释放", async () => {
    render(<Harness active />);
    openFromNotification(EARLY_ANCHOR_SEQ);
    await frames();
    const origins = ["peer_message", "subagent_results"] as const;
    for (const [index, systemOrigin] of origins.entries()) {
      const seq = HISTORY + index * 2;
      dismissTurnNotices(THREAD, { systemOrigin });
      append([{ ...segment(seq), metadata: { systemOrigin } }, segment(seq + 1)]);
      await frames();
      expect(useConversationFindStore.getState().revealByThread[THREAD]?.consumed).toBe(true);
      expect(mounted(EARLY_ANCHOR_SEQ)).toBe(true);
      expect(lockSpy).toHaveBeenCalledTimes(1);
    }
    append(range(HISTORY + 4, HISTORY + 6));
    await frames();
    expect(useConversationFindStore.getState().revealByThread[THREAD]).toBeUndefined();
  });

  it("releases the consumed anchor when a new user round appears", async () => {
    render(<Harness active />);
    openFromNotification(EARLY_ANCHOR_SEQ);
    await frames();
    expect(mounted(EARLY_ANCHOR_SEQ)).toBe(true);
    expect(useConversationFindStore.getState().revealByThread[THREAD]?.consumed).toBe(true);
    append(range(HISTORY, HISTORY + STREAMED));
    await frames();
    expect(useConversationFindStore.getState().revealByThread[THREAD]).toBeUndefined();
    expect(mounted(HISTORY + STREAMED - 1)).toBe(true);
  });

  it("releases the request when the user clicks back-to-bottom", async () => {
    render(<Harness active />);
    openFromNotification(EARLY_ANCHOR_SEQ);
    await frames();
    act(() => {
      fireEvent.click(container().parentElement!.querySelector(".sd-scrollBtn")!);
    });
    expect(useConversationFindStore.getState().revealByThread[THREAD]).toBeUndefined();
  });
});

describe("dismissTurnNotices on send", () => {
  it("clears a navigation reveal but leaves a Ctrl+F reveal alone", () => {
    const store = useConversationFindStore.getState();
    store.requestReveal(THREAD, "seg-1");
    dismissTurnNotices(THREAD);
    expect(useConversationFindStore.getState().revealByThread[THREAD]).toBeUndefined();
    store.requestReveal(THREAD, "seg-1", 0);
    dismissTurnNotices(THREAD);
    expect(useConversationFindStore.getState().revealByThread[THREAD]).toMatchObject({
      ordinal: 0,
    });
  });
});
