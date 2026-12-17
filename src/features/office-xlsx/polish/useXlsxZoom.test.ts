// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../platform/storage";
import type { XlsxGridApi } from "../ui/gridTypes";
import { useXlsxZoom, zoomKeyDirection } from "./useXlsxZoom";
import { loadZoom } from "./zoomMemory";

function fakeApi(root: HTMLElement) {
  const scrollTo = vi.fn();
  const api = {
    rootElement: () => root,
    scrollPosition: () => ({ left: 100, top: 0 }),
    scrollTo,
    bodyOrigin: () => ({ x: 0, y: 0 }),
  } as Partial<XlsxGridApi> as XlsxGridApi;
  return { api, scrollTo };
}

const keys = (code: string, extra: Partial<KeyboardEvent> = {}) => ({
  ctrlKey: true,
  altKey: true,
  shiftKey: false,
  metaKey: false,
  code,
  ...extra,
});

beforeEach(() => {
  scopedLocalStorage.removeItem(STORAGE_KEY.SE_XLSX_ZOOM_V1);
});

describe("zoomKeyDirection", () => {
  it("only accepts Ctrl+Alt+= / Ctrl+Alt+-", () => {
    expect(zoomKeyDirection(keys("Equal"))).toBe(1);
    expect(zoomKeyDirection(keys("NumpadSubtract"))).toBe(-1);
    expect(zoomKeyDirection(keys("Equal", { altKey: false }))).toBe(0);
    expect(zoomKeyDirection(keys("Digit0"))).toBe(0);
    expect(zoomKeyDirection(keys("Minus", { shiftKey: true }))).toBe(0);
  });
});

describe("useXlsxZoom", () => {
  it("zooms on Ctrl+wheel around the pointer, remembers per file and ignores plain wheel", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const { api, scrollTo } = fakeApi(root);
    const ref = { current: api };
    const { result } = renderHook(() => useXlsxZoom("D:/a.xlsx", "s1", ref));
    expect(result.current.zoom).toBe(1);

    const plain = new WheelEvent("wheel", { deltaY: -100, cancelable: true });
    act(() => {
      root.dispatchEvent(plain);
    });
    expect(plain.defaultPrevented).toBe(false);
    expect(result.current.zoom).toBe(1);

    const zoomIn = new WheelEvent("wheel", {
      deltaY: -100,
      ctrlKey: true,
      clientX: 200,
      cancelable: true,
    });
    act(() => {
      root.dispatchEvent(zoomIn);
    });
    expect(zoomIn.defaultPrevented).toBe(true);
    expect(result.current.zoom).toBe(1.1);
    expect(loadZoom("D:/a.xlsx")).toBe(1.1);
    // 指针下的逻辑点 100 + 200 = 300 缩放后仍在指针下：300 - 200 / 1.1
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.calls[0][0]).toBeCloseTo(300 - 200 / 1.1);
    root.remove();
  });

  it("steps with Ctrl+Alt+- and leaves other keys alone", () => {
    const root = document.createElement("div");
    const { api } = fakeApi(root);
    const { result } = renderHook(() => useXlsxZoom("D:/b.xlsx", "s1", { current: api }));
    const other = new KeyboardEvent("keydown", { code: "Minus", ctrlKey: true, cancelable: true });
    act(() => {
      root.dispatchEvent(other);
    });
    expect(other.defaultPrevented).toBe(false);
    act(() => {
      root.dispatchEvent(
        new KeyboardEvent("keydown", { code: "Minus", ctrlKey: true, altKey: true }),
      );
    });
    expect(result.current.zoom).toBe(0.9);
  });
});

/** Ctrl+滚轮向上一格（够走一档）。 */
function ctrlWheel(target: HTMLElement): WheelEvent {
  const event = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe("useXlsxZoom listener binding (11-23 ⑧)", () => {
  it("binds once the grid shows up after the first effect", () => {
    const root = document.createElement("div");
    const ref: { current: XlsxGridApi | null } = { current: null };
    const { result, rerender } = renderHook(() => useXlsxZoom("D:/c.xlsx", "s1", ref));

    // 网格还没交出 api：此时没有监听可挂
    ref.current = fakeApi(root).api;
    expect(ctrlWheel(root).defaultPrevented).toBe(false);

    // 所在组件下一次渲染（网格挂上后父组件总会再渲染）就补挂上
    rerender();
    const event = ctrlWheel(root);
    expect(event.defaultPrevented).toBe(true);
    expect(result.current.zoom).toBe(1.1);
  });

  it("moves the listener when the grid remounts with a new root element", () => {
    const oldRoot = document.createElement("div");
    const newRoot = document.createElement("div");
    const ref: { current: XlsxGridApi | null } = { current: fakeApi(oldRoot).api };
    const { result, rerender } = renderHook(() => useXlsxZoom("D:/d.xlsx", "s1", ref));

    // 如 readOnly 切换时编辑外壳换了包裹结构，网格重挂，根元素换成新的
    const fresh = fakeApi(newRoot);
    ref.current = fresh.api;
    rerender();

    expect(ctrlWheel(oldRoot).defaultPrevented).toBe(false);
    expect(ctrlWheel(newRoot).defaultPrevented).toBe(true);
    expect(result.current.zoom).toBe(1.1);
    // 以指针为中心用的是新网格的 api
    expect(fresh.scrollTo).toHaveBeenCalledTimes(1);
  });

  it("unbinds when the grid goes away and on unmount", () => {
    const root = document.createElement("div");
    const ref: { current: XlsxGridApi | null } = { current: fakeApi(root).api };
    const { rerender, unmount } = renderHook(() => useXlsxZoom("D:/e.xlsx", "s1", ref));
    expect(ctrlWheel(root).defaultPrevented).toBe(true);

    ref.current = null;
    rerender();
    expect(ctrlWheel(root).defaultPrevented).toBe(false);

    ref.current = fakeApi(root).api;
    rerender();
    expect(ctrlWheel(root).defaultPrevented).toBe(true);
    unmount();
    expect(ctrlWheel(root).defaultPrevented).toBe(false);
  });
});
