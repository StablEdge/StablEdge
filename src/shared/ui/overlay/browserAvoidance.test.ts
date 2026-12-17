// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BROWSER_NATIVE_SURFACE_SELECTOR,
  acquireOverlayBrowserAvoidance,
  overlayOverlapsBrowser,
  useOverlayBrowserAvoidance,
} from "./browserAvoidance";

const store = vi.hoisted(() => ({
  suspend: vi.fn<() => void>(),
  resume: vi.fn<() => void>(),
  hook: vi.fn<(active: boolean) => void>(),
}));

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  suspendBrowserViewsForOverlay: store.suspend,
  resumeBrowserViewsForOverlay: store.resume,
  useSuspendBrowserViewsForOverlay: store.hook,
}));

function placeAt(element: Element, left: number, top: number, width: number, height: number) {
  element.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

/** 左边 0~600 是一块显示中的浏览器。 */
function mountBrowser(): HTMLElement {
  const surface = document.createElement("div");
  surface.setAttribute(BROWSER_NATIVE_SURFACE_SELECTOR.slice(1, -1), "");
  placeAt(surface, 0, 0, 600, 600);
  document.body.appendChild(surface);
  return surface;
}

function overlayAt(left: number): HTMLElement {
  const overlay = document.createElement("div");
  placeAt(overlay, left, 500, 200, 40);
  document.body.appendChild(overlay);
  return overlay;
}

beforeEach(() => {
  store.suspend.mockClear();
  store.resume.mockClear();
  store.hook.mockClear();
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("acquireOverlayBrowserAvoidance", () => {
  it("取一次挂一次，释放函数重复调用只恢复一次", () => {
    const release = acquireOverlayBrowserAvoidance();
    expect(store.suspend).toHaveBeenCalledTimes(1);
    release();
    release();
    expect(store.resume).toHaveBeenCalledTimes(1);
  });

  it("两个持有者各自释放，互不多减", () => {
    const first = acquireOverlayBrowserAvoidance();
    const second = acquireOverlayBrowserAvoidance();
    first();
    first();
    expect(store.resume).toHaveBeenCalledTimes(1);
    second();
    expect(store.resume).toHaveBeenCalledTimes(2);
  });
});

describe("overlayOverlapsBrowser", () => {
  it("没有显示中的浏览器：不让位（尺寸为零的隐藏标签不算）", () => {
    const hidden = mountBrowser();
    placeAt(hidden, 0, 0, 0, 0);
    expect(overlayOverlapsBrowser(overlayAt(100))).toBe(false);
    expect(overlayOverlapsBrowser(null)).toBe(false);
  });

  it("压到浏览器才让位，只贴边不算", () => {
    mountBrowser();
    expect(overlayOverlapsBrowser(overlayAt(500))).toBe(true);
    expect(overlayOverlapsBrowser(overlayAt(600))).toBe(false);
    expect(overlayOverlapsBrowser(overlayAt(800))).toBe(false);
  });

  it("有浏览器但拿不到浮层矩形：按让位处理", () => {
    mountBrowser();
    expect(overlayOverlapsBrowser(null)).toBe(true);
    const unsized = document.createElement("div");
    placeAt(unsized, 0, 0, 0, 0);
    expect(overlayOverlapsBrowser(unsized)).toBe(true);
  });
});

describe("useOverlayBrowserAvoidance 重叠模式（给了 overlayRef 就是默认）", () => {
  it("不重叠：从头到尾不动浏览器", () => {
    mountBrowser();
    const ref = { current: overlayAt(800) };
    const { rerender, unmount } = renderHook(
      ({ active }) => useOverlayBrowserAvoidance(active, { overlayRef: ref }),
      { initialProps: { active: true } },
    );
    rerender({ active: true });
    unmount();
    expect(store.suspend).not.toHaveBeenCalled();
    expect(store.resume).not.toHaveBeenCalled();
    // 重叠模式不走常规挂起。
    expect(store.hook).not.toHaveBeenCalledWith(true);
  });

  it("重叠就让位，挪开、关掉或卸载都恢复，且只恢复一次", () => {
    mountBrowser();
    const overlay = overlayAt(500);
    const ref = { current: overlay };
    const { rerender, unmount } = renderHook(
      ({ active }) => useOverlayBrowserAvoidance(active, { overlayRef: ref }),
      { initialProps: { active: true } },
    );
    rerender({ active: true });
    expect(store.suspend).toHaveBeenCalledTimes(1);

    placeAt(overlay, 800, 500, 200, 40);
    rerender({ active: true });
    expect(store.resume).toHaveBeenCalledTimes(1);

    placeAt(overlay, 500, 500, 200, 40);
    rerender({ active: true });
    expect(store.suspend).toHaveBeenCalledTimes(2);

    rerender({ active: false });
    expect(store.resume).toHaveBeenCalledTimes(2);

    rerender({ active: true });
    expect(store.suspend).toHaveBeenCalledTimes(3);
    unmount();
    expect(store.resume).toHaveBeenCalledTimes(3);
  });

  it("位置在渲染之后才变（定位、动画）：不重渲染也会跟上", async () => {
    mountBrowser();
    const overlay = overlayAt(800);
    const ref = { current: overlay };
    renderHook(() => useOverlayBrowserAvoidance(true, { overlayRef: ref }));
    expect(store.suspend).not.toHaveBeenCalled();
    placeAt(overlay, 500, 500, 200, 40);
    await vi.waitFor(() => expect(store.suspend).toHaveBeenCalledTimes(1));
  });

  it("不传 overlayRef（拿不到矩形）或 fullscreen：一打开就让位", () => {
    renderHook(() => useOverlayBrowserAvoidance(true));
    expect(store.hook).toHaveBeenLastCalledWith(true);
    store.hook.mockClear();
    const ref = { current: overlayAt(800) };
    renderHook(() => useOverlayBrowserAvoidance(true, { overlayRef: ref, fullscreen: true }));
    expect(store.hook).toHaveBeenLastCalledWith(true);
    expect(store.suspend).not.toHaveBeenCalled();
  });
});
