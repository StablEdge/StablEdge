/**
 * 流式输出中对话内查找（用户 11-25 报）：命中定位后视口停在关键词处，不被跟随底部拉回；
 * 关掉查找时停在底部附近就恢复跟随，否则留在原处；用户自己滚回底部也恢复跟随。
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatScroll } from "../../components/Chat/useChatScroll";
import { FIND_REVEAL_MAX_FRAMES, FIND_SEGMENT_ATTR } from "./constants";
import { useConversationFindStore } from "./conversationFindStore";
import { useConversationFindReveal } from "./useConversationFindReveal";
import { installFakeHighlights, type InstalledHighlights } from "./__tests__/fakeHighlights";

const THREAD = "t-stream-find";
const SEGMENT = "s1";
const CLIENT = 300;

let fake: InstalledHighlights;
const metrics = { scrollHeight: 3000 };

function Harness({ version }: { version: number }) {
  const scroll = useChatScroll({
    contentVersion: [version],
    isStreaming: true,
    latestUserTurnId: null,
  });
  useConversationFindReveal(
    true,
    THREAD,
    scroll.scrollContainerRef,
    version,
    scroll.lockAutoScroll,
  );
  return (
    <div ref={scroll.scrollContainerRef} data-testid="scroller">
      <div {...{ [FIND_SEGMENT_ATTR]: SEGMENT }}>
        <p>needle text</p>
      </div>
    </div>
  );
}

function scroller(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-testid='scroller']")!;
}

function flush() {
  act(() => {
    vi.advanceTimersByTime(FIND_REVEAL_MAX_FRAMES + 50);
  });
}

/** 浏览器滚动（定位的平滑滚动或用户拖动）后派发的 scroll 事件。 */
function scrollTo(top: number) {
  act(() => {
    scroller().scrollTop = top;
    scroller().dispatchEvent(new Event("scroll"));
  });
}

/** 流式长高一截并提交一次新内容。 */
function grow(view: ReturnType<typeof render>, version: number) {
  metrics.scrollHeight += 600;
  view.rerender(<Harness version={version} />);
  flush();
}

const bottom = () => metrics.scrollHeight - CLIENT;

function mountAtBottom() {
  metrics.scrollHeight = 3000;
  const view = render(<Harness version={1} />);
  Object.defineProperty(scroller(), "scrollHeight", { get: () => metrics.scrollHeight });
  Object.defineProperty(scroller(), "clientHeight", { get: () => CLIENT });
  scroller().getBoundingClientRect = () => ({ top: 0, bottom: CLIENT }) as DOMRect;
  grow(view, 2);
  expect(scroller().scrollTop).toBe(bottom());
  return view;
}

/** 打开查找并跳到命中；平滑滚动头一帧还在底部容差内，随后落在关键词处。 */
function findAndLand(view: ReturnType<typeof render>, landing: number) {
  act(() => {
    const store = useConversationFindStore.getState();
    store.open(THREAD);
    store.setQuery(THREAD, "needle");
    store.requestReveal(THREAD, SEGMENT, 0);
  });
  flush();
  scrollTo(bottom() - 10);
  scrollTo(landing);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  fake = installFakeHighlights();
  HTMLElement.prototype.scrollIntoView = vi.fn() as unknown as HTMLElement["scrollIntoView"];
  HTMLElement.prototype.scrollTo = vi.fn() as unknown as HTMLElement["scrollTo"];
  useConversationFindStore.setState({ byThread: {}, revealByThread: {} });
});

afterEach(() => {
  fake.uninstall();
  vi.useRealTimers();
});

describe("流式输出中的对话内查找", () => {
  it("命中定位后流式继续长高，视口仍停在关键词处", () => {
    const view = findAndLand(mountAtBottom(), 1200);
    grow(view, 3);
    grow(view, 4);
    expect(scroller().scrollTop).toBe(1200);
  });

  it("关掉查找：不在底部附近就留在原处", () => {
    const view = findAndLand(mountAtBottom(), 1200);
    act(() => useConversationFindStore.getState().close(THREAD));
    grow(view, 3);
    expect(scroller().scrollTop).toBe(1200);
  });

  it("关掉查找：命中就在底部附近则恢复跟随", () => {
    const view = mountAtBottom();
    findAndLand(view, bottom() - 5);
    grow(view, 3);
    expect(scroller().scrollTop).toBe(3600 - CLIENT - 5);
    act(() => {
      scroller().scrollTop = bottom();
      useConversationFindStore.getState().close(THREAD);
    });
    grow(view, 4);
    expect(scroller().scrollTop).toBe(bottom());
  });

  it("用户自己滚回底部后恢复跟随", () => {
    const view = findAndLand(mountAtBottom(), 1200);
    act(() => {
      scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));
    });
    scrollTo(bottom());
    grow(view, 3);
    expect(scroller().scrollTop).toBe(bottom());
  });
});
