// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOTION_FORCED_ATTR, REDUCED_MOTION_QUERY } from "./constants";
import {
  motionForced,
  prefersReducedMotion,
  subscribeReducedMotion,
  systemPrefersReducedMotion,
} from "./prefersReducedMotion";

/**
 * 可在运行中翻转的系统「减少动态效果」。jsdom 没有 window.matchMedia，spyOn 无从下手，
 * 直接把桩定义到 window 上，afterEach 里删掉。
 */
function stubSystem(initial: boolean) {
  let reduce = initial;
  const listeners = new Set<() => void>();
  const matchMedia = vi.fn(
    (query: string) =>
      ({
        get matches() {
          return query === REDUCED_MOTION_QUERY && reduce;
        },
        media: query,
        addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
        removeEventListener: (_type: string, cb: () => void) => listeners.delete(cb),
      }) as unknown as MediaQueryList,
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: matchMedia,
  });
  return {
    set(next: boolean) {
      reduce = next;
      for (const cb of listeners) cb();
    },
    listenerCount: () => listeners.size,
  };
}

const flushObserver = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  Reflect.deleteProperty(window, "matchMedia");
  vi.restoreAllMocks();
  document.documentElement.removeAttribute(MOTION_FORCED_ATTR);
});

describe("prefersReducedMotion", () => {
  it("系统关动画且没选始终开启 → 停动效", () => {
    stubSystem(true);
    expect(systemPrefersReducedMotion()).toBe(true);
    expect(motionForced()).toBe(false);
    expect(prefersReducedMotion()).toBe(true);
  });

  it("系统关动画但选了始终开启 → 不停", () => {
    stubSystem(true);
    document.documentElement.setAttribute(MOTION_FORCED_ATTR, "");
    expect(systemPrefersReducedMotion()).toBe(true);
    expect(prefersReducedMotion()).toBe(false);
  });

  it("系统没关动画 → 不停，与设置无关", () => {
    stubSystem(false);
    expect(prefersReducedMotion()).toBe(false);
    document.documentElement.setAttribute(MOTION_FORCED_ATTR, "");
    expect(prefersReducedMotion()).toBe(false);
  });
});

describe("subscribeReducedMotion", () => {
  it("系统设置变化、窗口重新获得焦点、始终开启属性变化都会通知，取消后不再通知", async () => {
    const system = stubSystem(false);
    const listener = vi.fn();
    const unsubscribe = subscribeReducedMotion(listener);

    system.set(true);
    expect(listener).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event("focus"));
    expect(listener).toHaveBeenCalledTimes(2);

    document.dispatchEvent(new Event("visibilitychange"));
    expect(listener).toHaveBeenCalledTimes(3);

    document.documentElement.setAttribute(MOTION_FORCED_ATTR, "");
    await flushObserver();
    expect(listener).toHaveBeenCalledTimes(4);

    unsubscribe();
    expect(system.listenerCount()).toBe(0);
    system.set(false);
    window.dispatchEvent(new Event("focus"));
    document.documentElement.removeAttribute(MOTION_FORCED_ATTR);
    await flushObserver();
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
