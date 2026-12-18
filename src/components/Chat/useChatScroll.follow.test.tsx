// @vitest-environment jsdom
/**
 * 内测反馈 0020 回归：跟随（贴底）状态下内容增长时 scrollTop 不来回变、跟随态不被误判退出。
 *
 * 渲染层保证流式中最新一轮只长不缩（见 turn-fold/useHeldWhileStreaming）；这里锁住滚动层的另一半：
 * 只长的高度序列下 scrollTop 单调跟到底，浏览器夹紧 scrollTop 派发的 scroll 事件（哪怕落在用户
 * 输入窗口内）也不会把跟随锁死。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatScroll } from "./useChatScroll";

const CLIENT_HEIGHT = 600;

let onResize: () => void = () => {};

function setup(initialHeight: number) {
  const metrics = { scrollHeight: initialHeight, clientHeight: CLIENT_HEIGHT };
  const { result, rerender } = renderHook(
    ({ enabled, version }: { enabled: boolean; version: number }) =>
      useChatScroll({ enabled, contentVersion: [version], isStreaming: true }),
    { initialProps: { enabled: false, version: 0 } },
  );
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "scrollHeight", { get: () => metrics.scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { get: () => metrics.clientHeight });
  const bottom = () => Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  scroller.scrollTop = bottom();
  result.current.scrollContainerRef.current = scroller;
  document.body.append(scroller);
  rerender({ enabled: true, version: 0 });

  /** 内容高度变为 `height`：先按浏览器规则夹紧 scrollTop（变矮时会派发 scroll），再走 RO。 */
  const resizeTo = (height: number) => {
    metrics.scrollHeight = height;
    if (scroller.scrollTop > bottom()) {
      scroller.scrollTop = bottom();
      act(() => {
        scroller.dispatchEvent(new Event("scroll"));
      });
    }
    const before = scroller.scrollTop;
    act(() => onResize());
    if (scroller.scrollTop !== before) {
      act(() => {
        scroller.dispatchEvent(new Event("scroll"));
      });
    }
    return scroller.scrollTop;
  };
  return { scroller, bottom, resizeTo, rerender };
}

function isMonotonic(trace: number[]): boolean {
  return trace.every((top, i) => i === 0 || top >= trace[i - 1]);
}

beforeEach(() => {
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
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("0020 跟随状态下内容增长", () => {
  it("高度只增时每次都同步贴底，scrollTop 单调不减", () => {
    const { bottom, resizeTo, rerender } = setup(1200);
    const trace: number[] = [];
    let height = 1200;
    for (const delta of [18, 18, 30, 0, 96, 18, 28, 0, 140, 18]) {
      height += delta;
      trace.push(resizeTo(height));
      expect(trace[trace.length - 1]).toBe(bottom());
    }
    expect(isMonotonic(trace)).toBe(true);

    // 内容版本变化（新段落到达）走 rAF 贴底，同样不回退。
    height += 60;
    trace.push(resizeTo(height));
    rerender({ enabled: true, version: 1 });
    expect(isMonotonic(trace)).toBe(true);
  });

  it("用户刚滚过滚轮（意图窗口内）时高度收缩被夹紧，不退出跟随，后续增长照常贴底", () => {
    const { scroller, bottom, resizeTo } = setup(2000);
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 60 }));
    });
    resizeTo(1916);
    expect(scroller.scrollTop).toBe(bottom());

    resizeTo(1950);
    expect(scroller.scrollTop).toBe(bottom());
    resizeTo(2100);
    expect(scroller.scrollTop).toBe(bottom());
  });

  it("回看时被动夹到底不解锁；再次下滚到底才重新跟随", () => {
    const { scroller, bottom, resizeTo } = setup(4100);
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -490 }));
      scroller.scrollTop -= 490;
      scroller.dispatchEvent(new Event("scroll"));
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 90 }));
      scroller.scrollTop += 90;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(resizeTo(1850)).toBe(1250);
    expect(resizeTo(2200)).toBe(1250);
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 500 }));
      scroller.scrollTop = bottom();
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(resizeTo(2500)).toBe(bottom());
  });

  it("夹到底后再向下滚，无需额外 scroll 事件也能恢复跟随", () => {
    const { scroller, bottom, resizeTo } = setup(4100);
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -490 }));
      scroller.scrollTop -= 490;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(resizeTo(1850)).toBe(1250);
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 80 }));
    });
    expect(resizeTo(2500)).toBe(bottom());
  });

  it("对照：中途变矮（旧行为里预览 / 等待提示收起）时 scrollTop 先回退再被顶上，即贴底时的上下跳", () => {
    const { resizeTo } = setup(1200);
    const trace = [1218, 1134, 1164, 1080, 1110].map(resizeTo);
    expect(isMonotonic(trace)).toBe(false);
  });
});
