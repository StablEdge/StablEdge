/**
 * 需求变更（用户 11-17 11:45）：图片区域上直接滚轮就缩放，不用按 Ctrl；
 * 滚轮不外传（外层容器、对话区不滚，Ctrl + 滚轮也不触发应用整体缩放）。
 */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppZoomShortcuts } from "../../../components/Layout/useAppZoomShortcuts";
import { DEFAULT_FONT_SIZE, useThemeStore } from "../../../stores/themeStore";
import {
  OUTER_TEST_ID,
  ZoomPanHarness,
  canvasFrame,
  canvasImage,
  canvasViewport,
  layoutCanvas,
  zoomLabel,
} from "./__fixtures__/zoomPanHarness";

beforeEach(() => {
  useThemeStore.getState().setFontSize(DEFAULT_FONT_SIZE);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useZoomPan 滚轮", () => {
  it("普通滚轮直接缩放，Ctrl/Cmd + 滚轮同样缩放", () => {
    render(<ZoomPanHarness />);
    const viewport = canvasViewport();
    fireEvent.wheel(viewport, { deltaY: -100, clientX: 20, clientY: 20 });
    expect(zoomLabel()).toBe("pic.png · 111% · 0°");
    fireEvent.wheel(viewport, { deltaY: 100, clientX: 20, clientY: 20, ctrlKey: true });
    expect(zoomLabel()).toBe("pic.png · 100% · 0°");
    fireEvent.wheel(viewport, { deltaY: -100, clientX: 20, clientY: 20, metaKey: true });
    expect(zoomLabel()).toBe("pic.png · 111% · 0°");
  });

  it("缩放以光标为锚点：光标下那一点缩放前后不漂", () => {
    render(<ZoomPanHarness />);
    layoutCanvas();
    const image = canvasImage();
    const cursor = { clientX: 200, clientY: 150 };
    const ratioAt = () => {
      const rect = image.getBoundingClientRect();
      return {
        x: (cursor.clientX - rect.left) / rect.width,
        y: (cursor.clientY - rect.top) / rect.height,
      };
    };
    const before = ratioAt();
    const widthBefore = image.getBoundingClientRect().width;

    fireEvent.wheel(canvasViewport(), { deltaY: -300, ...cursor });
    expect(image.getBoundingClientRect().width).toBeGreaterThan(widthBefore);
    expect(ratioAt().x).toBeCloseTo(before.x, 5);
    expect(ratioAt().y).toBeCloseTo(before.y, 5);

    fireEvent.wheel(canvasViewport(), { deltaY: -200, ctrlKey: true, ...cursor });
    expect(ratioAt().x).toBeCloseTo(before.x, 5);
    expect(ratioAt().y).toBeCloseTo(before.y, 5);
  });

  it("滚轮被画布消化：阻止默认滚动，外层（含 React 祖先与 window）都收不到", () => {
    const outerReactWheel = vi.fn();
    render(
      <div onWheel={outerReactWheel}>
        <ZoomPanHarness />
      </div>,
    );
    const outerNative = vi.fn();
    const windowWheel = vi.fn();
    screen.getByTestId(OUTER_TEST_ID).addEventListener("wheel", outerNative);
    window.addEventListener("wheel", windowWheel);

    const event = new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
    act(() => {
      canvasViewport().dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(outerNative).not.toHaveBeenCalled();
    expect(outerReactWheel).not.toHaveBeenCalled();
    expect(windowWheel).not.toHaveBeenCalled();
    window.removeEventListener("wheel", windowWheel);
    expect(canvasViewport()).toHaveClass("overscroll-contain");
  });

  it("Ctrl + 滚轮在图片区（含浮条上）只缩放图片，不触发应用整体缩放", () => {
    renderHook(() => useAppZoomShortcuts());
    render(<ZoomPanHarness />);
    fireEvent.wheel(canvasViewport(), { deltaY: -100, ctrlKey: true });
    expect(zoomLabel()).toBe("pic.png · 111% · 0°");
    fireEvent.wheel(screen.getByRole("button", { name: "preview.zoomIn" }), {
      deltaY: 100,
      ctrlKey: true,
    });
    expect(zoomLabel()).toBe("pic.png · 100% · 0°");
    expect(useThemeStore.getState().fontSize).toBe(DEFAULT_FONT_SIZE);
  });

  it("触控板横向滑动与 Shift + 滚轮横向平移，不缩放", () => {
    render(<ZoomPanHarness />);
    const viewport = canvasViewport();
    viewport.scrollLeft = 100;
    fireEvent.wheel(viewport, { deltaX: 40, deltaY: 5 });
    expect(viewport.scrollLeft).toBe(140);
    fireEvent.wheel(viewport, { deltaY: -30, shiftKey: true });
    expect(viewport.scrollLeft).toBe(110);
    expect(zoomLabel()).toBe("pic.png · 100% · 0°");
  });

  it("非 passive 的滚轮监听在换图与卸载时解绑", () => {
    const add = vi.spyOn(EventTarget.prototype, "addEventListener");
    const remove = vi.spyOn(EventTarget.prototype, "removeEventListener");
    type Spy = { mock: { calls: unknown[][]; contexts: unknown[] } };
    const wheelCalls = (spy: Spy, target: HTMLElement) =>
      spy.mock.calls.filter(
        (call, index) => call[0] === "wheel" && spy.mock.contexts[index] === target,
      );

    const { rerender, unmount } = render(<ZoomPanHarness resetKey="a" />);
    const frame = canvasFrame();
    const [first] = wheelCalls(add, frame);
    expect(first?.[2]).toMatchObject({ passive: false });

    rerender(<ZoomPanHarness resetKey="b" />);
    expect(wheelCalls(remove, frame).map((call) => call[1])).toEqual([first?.[1]]);
    const added = wheelCalls(add, frame);
    expect(added).toHaveLength(2);
    const second = added[1];

    unmount();
    expect(wheelCalls(remove, frame).map((call) => call[1])).toEqual([first?.[1], second?.[1]]);
  });
});
