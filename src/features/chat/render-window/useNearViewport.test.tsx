/**
 * useNearViewport：重型子视图的按需创建门禁。
 *
 * - 有可滚动祖先时以它为 root 观察，进入预留带为 true、离开为 false（实例随之创建 / 释放）；
 * - 没有可滚动祖先（独立渲染 / 测试环境）时始终为 true；
 * - 节点晚于首屏出现（流式先有卡头后有 diff）时，换上真实节点后仍会开始观察。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEAR_VIEWPORT_ROOT_MARGIN, useNearViewport } from "./useNearViewport";

type Callback = (entries: Array<Pick<IntersectionObserverEntry, "isIntersecting">>) => void;

const observers: Array<{ callback: Callback; root: Element | null; rootMargin: string }> = [];

class FakeIntersectionObserver {
  constructor(callback: Callback, options: IntersectionObserverInit = {}) {
    observers.push({
      callback,
      root: (options.root as Element | null) ?? null,
      rootMargin: options.rootMargin ?? "",
    });
  }
  observe() {}
  disconnect() {}
}

let originalObserver: unknown;

beforeEach(() => {
  observers.length = 0;
  originalObserver = globalThis.IntersectionObserver;
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

afterEach(() => {
  vi.stubGlobal("IntersectionObserver", originalObserver);
});

function mountInScroller(): HTMLDivElement {
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  const element = document.createElement("div");
  scroller.appendChild(element);
  document.body.appendChild(scroller);
  return element;
}

describe("useNearViewport", () => {
  it("以最近的可滚动祖先为 root，进入预留带为 true、离开为 false", () => {
    const element = mountInScroller();
    const { result } = renderHook(() => useNearViewport(element));
    expect(result.current).toBe(false);
    expect(observers).toHaveLength(1);
    expect(observers[0].root).toBe(element.parentElement);
    expect(observers[0].rootMargin).toBe(NEAR_VIEWPORT_ROOT_MARGIN);

    act(() => observers[0].callback([{ isIntersecting: true }]));
    expect(result.current).toBe(true);
    act(() => observers[0].callback([{ isIntersecting: false }]));
    expect(result.current).toBe(false);
  });

  it("没有可滚动祖先时视为始终在附近", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    const { result } = renderHook(() => useNearViewport(element));
    expect(result.current).toBe(true);
    expect(observers).toHaveLength(0);
  });

  it("节点晚到时开始观察", () => {
    const { result, rerender } = renderHook(({ el }) => useNearViewport(el), {
      initialProps: { el: null as HTMLElement | null },
    });
    expect(result.current).toBe(false);
    expect(observers).toHaveLength(0);
    rerender({ el: mountInScroller() });
    expect(observers).toHaveLength(1);
    act(() => observers[0].callback([{ isIntersecting: true }]));
    expect(result.current).toBe(true);
  });
});
