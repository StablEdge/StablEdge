/**
 * 一次性跳转（通知 / 全局搜索 / 问题卡，没有 ordinal）的生命周期：定位一次即消费、
 * 落点底色闪现（公共跳转高亮）限时摘掉、切出切入不再滚动；Ctrl+F（有 ordinal）保持原行为。
 */
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  JUMP_HIGHLIGHT_ATTR,
  JUMP_HIGHLIGHT_KIND,
  JUMP_HIGHLIGHT_MS,
} from "../jump-highlight/constants";
import { FIND_ACTIVE_ATTR, FIND_REVEAL_MAX_FRAMES, FIND_SEGMENT_ATTR } from "./constants";
import { useConversationFindStore } from "./conversationFindStore";
import { pendingReveal } from "./pendingReveal";
import { useConversationFindReveal } from "./useConversationFindReveal";
import { useFindRevealNonce } from "./useFindRevealHit";
import { installFakeHighlights, type InstalledHighlights } from "./__tests__/fakeHighlights";

const THREAD = "t-life";
const SEGMENT = "s1";
/** 一帧 rAF 在测试 setup 里是 setTimeout 0；推进足够多帧让定位完成。 */
const FRAME_BUDGET_MS = FIND_REVEAL_MAX_FRAMES;

let fake: InstalledHighlights;
const scrollIntoView = vi.fn();

function Harness({ active }: { active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useConversationFindReveal(active, THREAD, ref, 0);
  return (
    <div ref={ref}>
      <div {...{ [FIND_SEGMENT_ATTR]: SEGMENT }}>
        <p>needle text</p>
      </div>
    </div>
  );
}

function NonceProbe() {
  return <span data-testid="nonce">{useFindRevealNonce([SEGMENT])}</span>;
}

function root(): HTMLElement {
  return document.querySelector<HTMLElement>(`[${FIND_SEGMENT_ATTR}="${SEGMENT}"]`)!;
}

function advanceFrames() {
  act(() => {
    vi.advanceTimersByTime(FRAME_BUDGET_MS);
  });
}

function reveal(ordinal?: number) {
  act(() => useConversationFindStore.getState().requestReveal(THREAD, SEGMENT, ordinal));
}

beforeEach(() => {
  vi.useFakeTimers();
  fake = installFakeHighlights();
  scrollIntoView.mockReset();
  HTMLElement.prototype.scrollIntoView = scrollIntoView as unknown as HTMLElement["scrollIntoView"];
  HTMLElement.prototype.scrollTo = vi.fn() as unknown as HTMLElement["scrollTo"];
  useConversationFindStore.setState({ byThread: {}, revealByThread: {} });
});

afterEach(() => {
  fake.uninstall();
  vi.useRealTimers();
});

describe("one-shot reveal lifecycle", () => {
  it("consumes the request once it lands and leaves nothing pending", () => {
    render(<Harness active />);
    reveal();
    advanceFrames();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    const request = useConversationFindStore.getState().revealByThread[THREAD];
    expect(request?.consumed).toBe(true);
    expect(pendingReveal(request)).toBeUndefined();
  });

  it("does not scroll again when the thread is switched out and back in", () => {
    const view = render(<Harness active />);
    reveal();
    advanceFrames();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    view.rerender(<Harness active={false} />);
    advanceFrames();
    view.rerender(<Harness active />);
    advanceFrames();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(root().hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
  });

  it("removes the jump highlight once the flash duration elapses", () => {
    render(<Harness active />);
    reveal();
    advanceFrames();
    expect(root().getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.BLOCK);
    act(() => {
      vi.advanceTimersByTime(JUMP_HIGHLIGHT_MS);
    });
    expect(root().hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
  });

  it("re-reveals when the same segment is requested again (second notification click)", () => {
    render(
      <>
        <Harness active />
        <NonceProbe />
      </>,
    );
    reveal();
    advanceFrames();
    expect(document.querySelector("[data-testid='nonce']")?.textContent).toBe("0");
    reveal();
    const request = useConversationFindStore.getState().revealByThread[THREAD];
    expect(request?.consumed).toBe(false);
    expect(document.querySelector("[data-testid='nonce']")?.textContent).toBe(
      String(request?.nonce),
    );
    advanceFrames();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(root().getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.BLOCK);
    expect(useConversationFindStore.getState().revealByThread[THREAD]?.consumed).toBe(true);
  });

  it("keeps Ctrl+F (ordinal) requests unconsumed and re-applied on every switch-in", () => {
    const view = render(<Harness active />);
    act(() => {
      const store = useConversationFindStore.getState();
      store.open(THREAD);
      store.setQuery(THREAD, "needle");
    });
    reveal(0);
    advanceFrames();
    const request = useConversationFindStore.getState().revealByThread[THREAD];
    // 查找请求不被消费：查找条开着时切回仍定位到当前命中。
    expect(request?.consumed).toBe(false);
    expect(root().getAttribute(FIND_ACTIVE_ATTR)).toBe("true");
    act(() => {
      vi.advanceTimersByTime(JUMP_HIGHLIGHT_MS);
    });
    expect(root().getAttribute(FIND_ACTIVE_ATTR)).toBe("true");
    view.rerender(<Harness active={false} />);
    advanceFrames();
    expect(root().hasAttribute(FIND_ACTIVE_ATTR)).toBe(false);
    view.rerender(<Harness active />);
    advanceFrames();
    expect(root().getAttribute(FIND_ACTIVE_ATTR)).toBe("true");
    // 兜底清除只针对一次性跳转，不动查找请求。
    act(() => useConversationFindStore.getState().clearNavigationReveal(THREAD));
    expect(useConversationFindStore.getState().revealByThread[THREAD]).toBeDefined();
  });
});
