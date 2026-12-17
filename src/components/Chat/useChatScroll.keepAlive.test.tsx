// @vitest-environment jsdom
/** 阶段 5：标签被保活上限卸载后重新挂载，按卸载前的锚点轮次还原视口。 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeThreadViewport } from "../../features/chat/keep-alive";
import { useChatScroll } from "./useChatScroll";

const KEY = "thread-keep-alive";

function rect(top: number, height: number) {
  return { top, bottom: top + height } as unknown as DOMRect;
}

/** 滚动容器顶边在 100px，内含相邻两轮，后一轮顶边在 `rowTop()`，前一轮高 500px。 */
function attachScroller(
  result: { current: ReturnType<typeof useChatScroll> },
  rowTop: () => number,
  [aboveId, roundId] = ["round-4", "round-5"],
) {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 3000 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 300 });
  scroller.getBoundingClientRect = () => rect(100, 300);
  const above = document.createElement("div");
  above.dataset.roundId = aboveId;
  above.getBoundingClientRect = () => rect(rowTop() - 500, 500);
  const row = document.createElement("div");
  row.dataset.roundId = roundId;
  row.getBoundingClientRect = () => rect(rowTop(), 400);
  scroller.append(above, row);
  result.current.scrollContainerRef.current = scroller;
  document.body.append(scroller);
  return scroller;
}

function mountView(initialEnabled: boolean) {
  return renderHook(
    ({ enabled }: { enabled: boolean }) =>
      useChatScroll({
        enabled,
        contentVersion: [],
        isStreaming: false,
        viewportKey: KEY,
      }),
    { initialProps: { enabled: initialEnabled } },
  );
}

/** 用户把视口滚到中段（滚轮上翻 → 锁定贴底），停下后记下锚点。 */
function userScrollsUp(scroller: HTMLElement) {
  act(() => {
    scroller.scrollTop = 1200;
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    scroller.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    vi.advanceTimersByTime(200);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  takeThreadViewport(KEY);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("useChatScroll keep-alive remount", () => {
  it("后台卸载后重新挂载，锚点轮次回到原来的屏幕位置", () => {
    const first = mountView(false);
    const scroller = attachScroller(first.result, () => 140);
    first.rerender({ enabled: true });
    userScrollsUp(scroller);
    first.rerender({ enabled: false });
    first.unmount();

    const second = mountView(false);
    let rowTop = 700;
    const next = attachScroller(second.result, () => rowTop - next.scrollTop);
    next.scrollTop = 0;
    second.rerender({ enabled: true });

    // 锚点轮次原先在容器顶边下方 40px。
    expect(rowTop - next.scrollTop - 100).toBe(40);
    rowTop = 0;
    expect(takeThreadViewport(KEY)).toBeUndefined();
  });

  it("离开时在跟随底部：重新挂载后贴底，不按锚点还原", () => {
    const first = mountView(false);
    attachScroller(first.result, () => 140);
    first.rerender({ enabled: true });
    first.rerender({ enabled: false });
    first.unmount();

    const second = mountView(false);
    const next = attachScroller(second.result, () => 700 - next.scrollTop);
    second.rerender({ enabled: true });
    act(() => {
      vi.runAllTimers();
    });

    expect(next.scrollTop).toBe(2700);
  });

  it("活动中关闭的标签不记视口", () => {
    const first = mountView(false);
    const scroller = attachScroller(first.result, () => 140);
    first.rerender({ enabled: true });
    userScrollsUp(scroller);
    first.unmount();

    expect(takeThreadViewport(KEY)).toBeUndefined();
  });

  it("锚点轮次已不在 DOM 里：退回贴底", () => {
    const first = mountView(false);
    const scroller = attachScroller(first.result, () => 140);
    first.rerender({ enabled: true });
    userScrollsUp(scroller);
    first.rerender({ enabled: false });
    first.unmount();

    const second = mountView(false);
    const next = attachScroller(second.result, () => 700 - next.scrollTop, ["round-x", "round-y"]);
    second.rerender({ enabled: true });
    act(() => {
      vi.runAllTimers();
    });

    expect(next.scrollTop).toBe(2700);
  });
});
