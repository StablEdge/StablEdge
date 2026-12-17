/**
 * useIncrementalRender：长列表分批挂载。
 *
 * - 有滚动容器时先挂一批，哨兵进入预留带再追加，每次追加后重建观察者；
 * - `mustInclude` 指向的下标总会被挂载（定位目标）；
 * - 没有滚动容器（测试 / 独立渲染）时一次性全量。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIncrementalRender } from "./useIncrementalRender";

type Callback = (entries: Array<Pick<IntersectionObserverEntry, "isIntersecting">>) => void;

const observers: Array<{ callback: Callback; disconnected: boolean }> = [];

class FakeIntersectionObserver {
  private readonly record: { callback: Callback; disconnected: boolean };
  constructor(callback: Callback) {
    this.record = { callback, disconnected: false };
    observers.push(this.record);
  }
  observe() {}
  disconnect() {
    this.record.disconnected = true;
  }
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

function sentinelInScroller(): HTMLDivElement {
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  const sentinel = document.createElement("div");
  scroller.appendChild(sentinel);
  document.body.appendChild(scroller);
  return sentinel;
}

const items = Array.from({ length: 25 }, (_, index) => index);

function latestObserver() {
  const live = observers.filter((observer) => !observer.disconnected);
  expect(live).toHaveLength(1);
  return live[0];
}

describe("useIncrementalRender", () => {
  it("先挂一批，哨兵进入预留带后追加，直到全部挂完", () => {
    const { result } = renderHook(() => useIncrementalRender(items, { batch: 10 }));
    expect(result.current.visible).toHaveLength(10);
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.sentinelRef(sentinelInScroller()));
    act(() => latestObserver().callback([{ isIntersecting: false }]));
    expect(result.current.visible).toHaveLength(10);

    act(() => latestObserver().callback([{ isIntersecting: true }]));
    expect(result.current.visible).toHaveLength(20);
    act(() => latestObserver().callback([{ isIntersecting: true }]));
    expect(result.current.visible).toHaveLength(25);
    expect(result.current.hasMore).toBe(false);
    expect(observers.every((observer) => observer.disconnected)).toBe(true);
  });

  it("mustInclude 指向的项总会被挂载", () => {
    const { result } = renderHook(() =>
      useIncrementalRender(items, { batch: 10, mustInclude: 17 }),
    );
    expect(result.current.visible).toHaveLength(18);
    expect(result.current.visible[17]).toBe(17);
  });

  it("没有滚动容器时一次性全量渲染", () => {
    const { result } = renderHook(() => useIncrementalRender(items, { batch: 10 }));
    const orphan = document.createElement("div");
    document.body.appendChild(orphan);
    act(() => result.current.sentinelRef(orphan));
    expect(result.current.visible).toHaveLength(25);
    expect(observers).toHaveLength(0);
  });
});
