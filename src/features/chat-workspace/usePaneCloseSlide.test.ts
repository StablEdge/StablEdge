// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOW_GRAPHICS_ATTR } from "../../shared/theme/constants";
import {
  PANE_CLOSE_SLIDE_MS,
  PANE_SLIDING_ATTR,
  usePaneCloseSlideStore,
} from "../../stores/paneCloseSlideStore";
import { usePaneCloseSlide, type LeafVisibility } from "./usePaneCloseSlide";

const FIRST_PX = 240;
const SECOND_PX = 560;
/** 两帧 rAF（起点帧 → 开始收缩）在假时钟下需要推进的时长。 */
const TWO_FRAMES_MS = 40;

function slot(size: number) {
  const el = document.createElement("div");
  el.getBoundingClientRect = () => ({ width: size, height: 600 }) as DOMRect;
  return { current: el };
}

const showAll: LeafVisibility = () => true;
const hideSome: LeafVisibility = () => false;

function setup(initialSecond = true) {
  const slotRefs = [slot(FIRST_PX), slot(SECOND_PX)] as const;
  return renderHook(
    (props: { second: boolean; isVisible: LeafVisibility }) =>
      usePaneCloseSlide({
        isRow: true,
        firstVisible: true,
        secondVisible: props.second,
        isVisible: props.isVisible,
        slotRefs,
      }),
    { initialProps: { second: initialSecond, isVisible: initialSecond ? showAll : hideSome } },
  );
}

function mockReducedMotion(reduced: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("reduce"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

describe("usePaneCloseSlide", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    usePaneCloseSlideStore.setState({ closing: new Set(), sliding: 0 });
    document.documentElement.removeAttribute(LOW_GRAPHICS_ATTR);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute(LOW_GRAPHICS_ATTR);
  });

  it("一侧关闭时从原尺寸收缩到 0，内容保持原尺寸并沿用关闭前的可见性", () => {
    const { result, rerender } = setup();
    expect(result.current.closingSide).toBeNull();

    rerender({ second: false, isVisible: hideSome });
    expect(result.current.closingSide).toBe(1);
    expect(result.current.slotStyle(1)?.flex).toBe(`0 0 ${SECOND_PX}px`);
    expect(result.current.innerStyle(1)).toMatchObject({ width: SECOND_PX });
    expect(result.current.slotAttrs(1)).toHaveProperty(PANE_SLIDING_ATTR);
    expect(result.current.visibilityFor(1)).toBe(showAll);
    expect(result.current.slotStyle(0)).toBeUndefined();
    expect(usePaneCloseSlideStore.getState().sliding).toBe(1);

    act(() => vi.advanceTimersByTime(TWO_FRAMES_MS));
    expect(result.current.slotStyle(1)?.flex).toBe("0 0 0px");

    act(() => vi.advanceTimersByTime(PANE_CLOSE_SLIDE_MS));
    expect(result.current.closingSide).toBeNull();
    expect(usePaneCloseSlideStore.getState().sliding).toBe(0);
  });

  it("滑出途中重新打开则立即回到正常布局", () => {
    const { result, rerender } = setup();
    rerender({ second: false, isVisible: hideSome });
    expect(result.current.closingSide).toBe(1);

    rerender({ second: true, isVisible: showAll });
    expect(result.current.closingSide).toBeNull();
    expect(result.current.slotStyle(1)).toBeUndefined();
  });

  it("一侧重新显示时从 0 展开到分配给它的尺寸，内容始终是最终尺寸（不逐帧重排）", () => {
    const { result, rerender } = setup(false);
    expect(result.current.slotStyle(1)).toBeUndefined();

    rerender({ second: true, isVisible: showAll });
    expect(result.current.closingSide).toBeNull();
    // 起点帧不带过渡：否则会从量尺寸时排出的最终尺寸往 0 收，滑入就变成了原地弹出。
    expect(result.current.slotStyle(1)).toMatchObject({ flex: "0 0 0px", opacity: 0 });
    expect(result.current.slotStyle(1)?.transition).toBe("none");
    expect(result.current.slotClass(1)).toBe("justify-start");
    expect(result.current.innerStyle(1)).toMatchObject({ width: SECOND_PX });
    expect(usePaneCloseSlideStore.getState().sliding).toBe(1);

    act(() => vi.advanceTimersByTime(TWO_FRAMES_MS));
    expect(result.current.slotStyle(1)).toMatchObject({ flex: `0 0 ${SECOND_PX}px`, opacity: 1 });
    expect(result.current.slotStyle(1)?.transition).toContain(`${PANE_CLOSE_SLIDE_MS}ms`);
    expect(result.current.innerStyle(1)).toMatchObject({ width: SECOND_PX });

    act(() => vi.advanceTimersByTime(PANE_CLOSE_SLIDE_MS));
    expect(result.current.slotStyle(1)).toBeUndefined();
    expect(result.current.innerStyle(1)).toBeUndefined();
    expect(usePaneCloseSlideStore.getState().sliding).toBe(0);
  });

  it("滑入途中又被关上：不再按滑入摆放，改为从当前尺寸滑出", () => {
    const { result, rerender } = setup(false);
    rerender({ second: true, isVisible: showAll });
    expect(result.current.slotStyle(1)).toBeDefined();
    rerender({ second: false, isVisible: hideSome });
    expect(result.current.slotStyle(1)?.flex).not.toBe("0 0 0px");
  });

  it.each([
    ["减少动效", () => mockReducedMotion(true)],
    ["低图形模式", () => document.documentElement.setAttribute(LOW_GRAPHICS_ATTR, "")],
  ])("%s时不加过渡：显示、隐藏都直接切换", (_name, enable) => {
    enable();
    const { result, rerender } = setup();
    rerender({ second: false, isVisible: hideSome });
    expect(result.current.closingSide).toBeNull();
    expect(result.current.slotStyle(1)).toBeUndefined();
    expect(result.current.slotClass(1)).toBe("");

    rerender({ second: true, isVisible: showAll });
    expect(result.current.slotStyle(1)).toBeUndefined();
    expect(result.current.slotClass(1)).toBe("");
    expect(result.current.slotAttrs(1)).toEqual({});
    expect(usePaneCloseSlideStore.getState().sliding).toBe(0);
  });
});
