// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryAutoLoader } from "./useHistoryAutoLoader";

class IntersectionObserverMock {
  static instance: IntersectionObserverMock | null = null;
  readonly callback: IntersectionObserverCallback;
  readonly observe = vi.fn();
  readonly disconnect = vi.fn();
  readonly unobserve = vi.fn();
  readonly takeRecords = vi.fn(() => []);
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds = [0];

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    IntersectionObserverMock.instance = this;
  }
}

beforeEach(() => {
  IntersectionObserverMock.instance = null;
  vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useHistoryAutoLoader", () => {
  it("sentinel 进入滚动视口时自动请求上一页且单次观察只触发一次", () => {
    const root = document.createElement("div");
    const sentinel = document.createElement("div");
    const onLoadMore = vi.fn();
    const { result, rerender } = renderHook(
      ({ version }) => useHistoryAutoLoader(true, onLoadMore, { current: root }, version),
      { initialProps: { version: 0 } },
    );
    result.current.current = sentinel;
    rerender({ version: 1 });
    const observer = IntersectionObserverMock.instance;
    expect(observer?.observe).toHaveBeenCalledWith(sentinel);

    const entry = { isIntersecting: true } as IntersectionObserverEntry;
    act(() => {
      observer?.callback([entry], observer as unknown as IntersectionObserver);
      observer?.callback([entry], observer as unknown as IntersectionObserver);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});
