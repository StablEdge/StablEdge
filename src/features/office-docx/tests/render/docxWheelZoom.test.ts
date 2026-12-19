// @vitest-environment jsdom
/** Word Ctrl+滚轮缩放（11-23 ⑦）：纯函数 + useDocxWheelZoom 的挂载、让路、以指针为中心。 */
import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../../platform/os", () => ({ isMacOS: () => os.mac }));
import {
  DOCX_WHEEL_DELTA_MODE_LINE,
  DOCX_ZOOM_MAX,
  DOCX_ZOOM_MIN,
  DOCX_ZOOM_WHEEL_PX_PER_STEP,
} from "../../constants";
import { accumulateDocxWheel, anchoredDocxScroll, stepDocxZoom } from "../../ui/docxWheelZoom";
import { useDocxWheelZoom } from "../../ui/useDocxWheelZoom";

afterEach(() => {
  document.body.innerHTML = "";
  os.mac = false;
});

describe("accumulateDocxWheel", () => {
  it("每满一档走一档，向上滚放大，剩余量留到下次", () => {
    expect(accumulateDocxWheel(0, -DOCX_ZOOM_WHEEL_PX_PER_STEP, 0)).toEqual({
      steps: 1,
      pending: 0,
    });
    expect(accumulateDocxWheel(0, 250, 0)).toEqual({ steps: -2, pending: -50 });
    expect(accumulateDocxWheel(0, -30, 0)).toEqual({ steps: 0, pending: 30 });
  });

  it("换方向时丢掉旧的累计；按行滚动换算成像素", () => {
    expect(accumulateDocxWheel(80, 30, 0)).toEqual({ steps: 0, pending: -30 });
    expect(accumulateDocxWheel(0, -3, DOCX_WHEEL_DELTA_MODE_LINE).steps).toBe(1);
  });
});

describe("stepDocxZoom", () => {
  it("按档走、不出浮点尾差、夹在上下限里", () => {
    expect(stepDocxZoom(1, 1)).toBe(1.1);
    expect(stepDocxZoom(1.1, 2)).toBe(1.3);
    expect(stepDocxZoom(0.7, -1)).toBe(0.6);
    expect(stepDocxZoom(DOCX_ZOOM_MAX, 3)).toBe(DOCX_ZOOM_MAX);
    expect(stepDocxZoom(DOCX_ZOOM_MIN, -3)).toBe(DOCX_ZOOM_MIN);
  });
});

describe("anchoredDocxScroll", () => {
  it("指针下的点缩放前后停在原处，结果不小于 0", () => {
    expect(
      anchoredDocxScroll({
        oldZoom: 1,
        newZoom: 2,
        scrollLeft: 100,
        scrollTop: 50,
        pointerX: 20,
        pointerY: 10,
      }),
    ).toEqual({ left: 220, top: 110 });
    expect(
      anchoredDocxScroll({
        oldZoom: 2,
        newZoom: 1,
        scrollLeft: 0,
        scrollTop: 0,
        pointerX: 300,
        pointerY: 300,
      }),
    ).toEqual({ left: 0, top: 0 });
  });
});

function scrollBox(): HTMLDivElement {
  const root = document.createElement("div");
  root.getBoundingClientRect = () => new DOMRect(10, 20, 600, 400);
  document.body.appendChild(root);
  return root;
}

function ctrlWheel(target: HTMLElement, init: WheelEventInit = {}): WheelEvent {
  const event = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function useHarness(ref: { current: HTMLElement | null }) {
  const [zoom, setZoom] = useState(1);
  useDocxWheelZoom(ref, zoom, setZoom);
  return zoom;
}

describe("useDocxWheelZoom", () => {
  it("Ctrl+滚轮缩放并拦下事件（全局缩放让出），不按 Ctrl 的滚动不管", () => {
    const root = scrollBox();
    const { result } = renderHook(() => useHarness({ current: root }));

    const plain = ctrlWheel(root, { ctrlKey: false });
    expect(plain.defaultPrevented).toBe(false);
    expect(result.current).toBe(1);

    expect(ctrlWheel(root).defaultPrevented).toBe(true);
    expect(result.current).toBe(1.1);
    expect(ctrlWheel(root, { deltaY: 100 }).defaultPrevented).toBe(true);
    expect(result.current).toBe(1);
  });

  it("以指针为中心：新比例生效后把滚动位置挪过去", () => {
    const root = scrollBox();
    root.scrollLeft = 0;
    root.scrollTop = 0;
    const { result } = renderHook(() => useHarness({ current: root }));
    // 指针在容器内 (110, 220)：缩放到 1.1 后指针下的点应在 (11, 22) 的滚动处
    ctrlWheel(root, { clientX: 120, clientY: 240 });
    expect(result.current).toBe(1.1);
    expect(root.scrollLeft).toBeCloseTo(11);
    expect(root.scrollTop).toBeCloseTo(22);
  });

  it("滚动容器晚挂上、换了、卸载时都跟着挂 / 卸", () => {
    const ref: { current: HTMLElement | null } = { current: null };
    const { result, rerender, unmount } = renderHook(() => useHarness(ref));

    const first = scrollBox();
    ref.current = first;
    expect(ctrlWheel(first).defaultPrevented).toBe(false);
    rerender();
    expect(ctrlWheel(first).defaultPrevented).toBe(true);
    expect(result.current).toBe(1.1);

    const second = scrollBox();
    ref.current = second;
    rerender();
    expect(ctrlWheel(first).defaultPrevented).toBe(false);
    expect(ctrlWheel(second).defaultPrevented).toBe(true);

    unmount();
    expect(ctrlWheel(second).defaultPrevented).toBe(false);
  });

  it("Windows：Win(meta)+滚轮不缩放文档，也不标本地缩放", () => {
    const root = scrollBox();
    const { result } = renderHook(() => useHarness({ current: root }));
    expect(ctrlWheel(root, { ctrlKey: false, metaKey: true }).defaultPrevented).toBe(false);
    expect(result.current).toBe(1);
    expect(root.hasAttribute("data-app-zoom")).toBe(false);
  });

  it("macOS：⌘+滚轮缩放文档，滚动容器只声明滚轮本地缩放；捏合（ctrlKey）照旧", () => {
    os.mac = true;
    const root = scrollBox();
    const { result, unmount } = renderHook(() => useHarness({ current: root }));
    expect(root.getAttribute("data-app-zoom")).toBe("wheel");
    expect(ctrlWheel(root, { ctrlKey: false, metaKey: true }).defaultPrevented).toBe(true);
    expect(result.current).toBe(1.1);
    expect(ctrlWheel(root).defaultPrevented).toBe(true);
    expect(result.current).toBe(1.2);
    unmount();
    expect(root.hasAttribute("data-app-zoom")).toBe(false);
  });
});
