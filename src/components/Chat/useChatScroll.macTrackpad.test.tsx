// @vitest-environment jsdom
/**
 * 保护清单 §69：macOS 触控板在流式输出中从底部往上滑。每个 wheel 只滚几像素，始终落在「接近底部」
 * 的容差里；旧逻辑既不锁也会被 scroll 事件解锁，内容一长就被贴回底部，来回抽动。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../platform/os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/os")>()),
  isMacOS: () => true,
}));

import { useChatScroll } from "./useChatScroll";

const CLIENT_HEIGHT = 600;
let onResize: () => void = () => {};
let now = 1000;

function setup(initialHeight: number) {
  const metrics = { scrollHeight: initialHeight, clientHeight: CLIENT_HEIGHT };
  const { result, rerender } = renderHook(
    ({ enabled }: { enabled: boolean }) =>
      useChatScroll({ enabled, contentVersion: [0], isStreaming: true }),
    { initialProps: { enabled: false } },
  );
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "scrollHeight", { get: () => metrics.scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { get: () => metrics.clientHeight });
  const bottom = () => Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  scroller.scrollTop = bottom();
  result.current.scrollContainerRef.current = scroller;
  document.body.append(scroller);
  rerender({ enabled: true });

  /** 触控板一小步：先派 wheel，再由浏览器滚动并派 scroll。 */
  const swipe = (deltaY: number) => {
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY }));
    });
    scroller.scrollTop = Math.min(bottom(), Math.max(0, scroller.scrollTop + deltaY));
    act(() => {
      scroller.dispatchEvent(new Event("scroll"));
    });
  };
  /** 流式内容长高。 */
  const grow = (delta: number) => {
    metrics.scrollHeight += delta;
    act(() => onResize());
  };
  return { scroller, bottom, swipe, grow };
}

beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        onResize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("§69 mac 触控板流式中上滑", () => {
  it("小步上滑在底部容差内也退出跟随，内容长高不再贴回底部", () => {
    const { scroller, bottom, swipe, grow } = setup(2000);
    const tops: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      now += 16;
      swipe(-4);
      grow(12);
      tops.push(scroller.scrollTop);
    }
    // 每一步都比上一步更靠上（单调往上），没有被拉回底部。
    expect(tops.every((top, i) => i === 0 || top < tops[i - 1])).toBe(true);
    expect(scroller.scrollTop).toBeLessThan(bottom());
  });

  it("往下滑回底部后恢复跟随", () => {
    const { scroller, bottom, swipe, grow } = setup(2000);
    now += 16;
    swipe(-200);
    grow(40);
    expect(scroller.scrollTop).toBeLessThan(bottom());
    now += 1000; // 上滑意图窗口已过
    swipe(10_000);
    expect(scroller.scrollTop).toBe(bottom());
    grow(40);
    expect(scroller.scrollTop).toBe(bottom());
  });
});
