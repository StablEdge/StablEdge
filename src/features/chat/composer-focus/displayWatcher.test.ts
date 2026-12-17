/**
 * 「输入框重新显示」信号：只在面积从 0 变成非 0 时回调，ResizeObserver 不存在时不监听。
 */
import { describe, expect, it, vi } from "vitest";
import { resizeDisplayWatcher } from "./displayWatcher";

type ObserverCallback = (entries: Array<{ target: Element; contentRect: DOMRectReadOnly }>) => void;

const SHOWN = { width: 320, height: 48 } as DOMRectReadOnly;
const HIDDEN = { width: 0, height: 0 } as DOMRectReadOnly;

function fakeWindow() {
  let callback: ObserverCallback | null = null;
  const observed = new Set<Element>();
  let disconnected = false;
  class FakeResizeObserver {
    constructor(next: ObserverCallback) {
      callback = next;
    }
    observe(el: Element) {
      observed.add(el);
    }
    unobserve(el: Element) {
      observed.delete(el);
    }
    disconnect() {
      disconnected = true;
      observed.clear();
    }
  }
  const win = { ResizeObserver: FakeResizeObserver } as unknown as Window;
  return {
    win,
    observed,
    isDisconnected: () => disconnected,
    report: (target: Element, contentRect: DOMRectReadOnly) =>
      callback?.([{ target, contentRect }]),
  };
}

/** node 环境下没有 DOM，用不带原型的对象充当被观察的元素即可。 */
function fakeElement(): Element {
  return {} as Element;
}

describe("resizeDisplayWatcher", () => {
  it("面积 0 → 非 0 时回调一次，尺寸变化不重复回调", () => {
    const fake = fakeWindow();
    const onShown = vi.fn();
    const watcher = resizeDisplayWatcher(fake.win)(onShown);
    const el = fakeElement();
    watcher.watch(el);
    expect(fake.observed.has(el)).toBe(true);
    fake.report(el, SHOWN);
    fake.report(el, { width: 400, height: 60 } as DOMRectReadOnly);
    expect(onShown).toHaveBeenCalledTimes(1);
    expect(onShown).toHaveBeenCalledWith(el);
  });

  it("隐藏后再显示：再回调一次", () => {
    const fake = fakeWindow();
    const onShown = vi.fn();
    const watcher = resizeDisplayWatcher(fake.win)(onShown);
    const el = fakeElement();
    watcher.watch(el);
    fake.report(el, SHOWN);
    fake.report(el, HIDDEN);
    fake.report(el, SHOWN);
    expect(onShown).toHaveBeenCalledTimes(2);
  });

  it("一直是 0 面积不回调；unwatch 后清掉记录、dispose 断开观察", () => {
    const fake = fakeWindow();
    const onShown = vi.fn();
    const watcher = resizeDisplayWatcher(fake.win)(onShown);
    const el = fakeElement();
    watcher.watch(el);
    fake.report(el, HIDDEN);
    expect(onShown).not.toHaveBeenCalled();
    watcher.unwatch(el);
    expect(fake.observed.has(el)).toBe(false);
    watcher.dispose();
    expect(fake.isDisconnected()).toBe(true);
  });

  it("没有 ResizeObserver：空操作", () => {
    const onShown = vi.fn();
    const watcher = resizeDisplayWatcher({} as Window)(onShown);
    expect(() => {
      watcher.watch(fakeElement());
      watcher.unwatch(fakeElement());
      watcher.dispose();
    }).not.toThrow();
    expect(onShown).not.toHaveBeenCalled();
  });
});
