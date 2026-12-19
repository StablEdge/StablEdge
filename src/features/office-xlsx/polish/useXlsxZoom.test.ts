// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => os.mac }));

import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../platform/storage";
import type { XlsxGridApi } from "../ui/gridTypes";
import { isZoomResetKey, useXlsxZoom, zoomKeyDirection } from "./useXlsxZoom";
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
afterEach(() => {
  os.mac = false;
});

describe("zoomKeyDirection", () => {
  it("only accepts Ctrl+Alt+= / Ctrl+Alt+-", () => {
    expect(zoomKeyDirection(keys("Equal"))).toBe(1);
    expect(zoomKeyDirection(keys("NumpadSubtract"))).toBe(-1);
    expect(zoomKeyDirection(keys("Equal", { altKey: false }))).toBe(0);
    expect(zoomKeyDirection(keys("Digit0"))).toBe(0);
    expect(zoomKeyDirection(keys("Minus", { shiftKey: true }))).toBe(0);
  });

  it("Windows 上 Ctrl+= / Win+= 不归表格（仍是整个应用的缩放），没有复位键", () => {
    const ctrlEq = keys("Equal", { altKey: false, key: "=" });
    expect(zoomKeyDirection(ctrlEq, false)).toBe(0);
    expect(
      zoomKeyDirection(
        keys("Equal", { ctrlKey: false, altKey: false, metaKey: true, key: "=" }),
        false,
      ),
    ).toBe(0);
    expect(isZoomResetKey(keys("Digit0", { altKey: false, key: "0" }), false)).toBe(false);
  });

  it("macOS：⌘= / ⌘+ / ⌘- / ⌘_ 缩放、⌘0 复位，⌃⌥= / ⌃⌥- 照旧", () => {
    const cmd = (code: string, key: string, extra: Partial<KeyboardEvent> = {}) =>
      keys(code, { ctrlKey: false, altKey: false, metaKey: true, key, ...extra });
    expect(zoomKeyDirection(cmd("Equal", "="), true)).toBe(1);
    expect(zoomKeyDirection(cmd("Equal", "+", { shiftKey: true }), true)).toBe(1);
    expect(zoomKeyDirection(cmd("Minus", "-"), true)).toBe(-1);
    expect(zoomKeyDirection(cmd("Minus", "_", { shiftKey: true }), true)).toBe(-1);
    expect(zoomKeyDirection(cmd("KeyA", "a"), true)).toBe(0);
    expect(zoomKeyDirection(keys("Equal", { key: "≠" }), true)).toBe(1);
    expect(zoomKeyDirection(cmd("Equal", "≠", { altKey: true }), true)).toBe(0);
    expect(isZoomResetKey(cmd("Digit0", "0"), true)).toBe(true);
    expect(isZoomResetKey(cmd("Digit0", "0", { altKey: true }), true)).toBe(false);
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

  it("Windows 上 ⌘(meta)+滚轮不缩放、不标本地缩放", () => {
    const root = document.createElement("div");
    const { api } = fakeApi(root);
    const { result } = renderHook(() => useXlsxZoom("D:/w.xlsx", "s1", { current: api }));
    const metaWheel = new WheelEvent("wheel", { deltaY: -100, metaKey: true, cancelable: true });
    act(() => {
      root.dispatchEvent(metaWheel);
    });
    expect(metaWheel.defaultPrevented).toBe(false);
    expect(result.current.zoom).toBe(1);
    expect(root.hasAttribute("data-app-zoom")).toBe(false);
  });

  it("macOS：⌘+滚轮缩放表格，⌘= / ⌘0 在网格里生效，根元素声明本地缩放", () => {
    os.mac = true;
    const root = document.createElement("div");
    const { api } = fakeApi(root);
    const { result, unmount } = renderHook(() => useXlsxZoom("D:/m.xlsx", "s1", { current: api }));
    expect(root.getAttribute("data-app-zoom")).toBe("local");
    const metaWheel = new WheelEvent("wheel", { deltaY: -100, metaKey: true, cancelable: true });
    act(() => {
      root.dispatchEvent(metaWheel);
    });
    expect(metaWheel.defaultPrevented).toBe(true);
    expect(result.current.zoom).toBe(1.1);
    const cmdEq = new KeyboardEvent("keydown", {
      key: "=",
      code: "Equal",
      metaKey: true,
      cancelable: true,
    });
    act(() => {
      root.dispatchEvent(cmdEq);
    });
    expect(cmdEq.defaultPrevented).toBe(true);
    expect(result.current.zoom).toBeGreaterThan(1.1);
    act(() => {
      root.dispatchEvent(new KeyboardEvent("keydown", { key: "0", code: "Digit0", metaKey: true }));
    });
    expect(result.current.zoom).toBe(1);
    unmount();
    expect(root.hasAttribute("data-app-zoom")).toBe(false);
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
