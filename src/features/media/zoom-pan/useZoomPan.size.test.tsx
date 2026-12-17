/**
 * 用户 11-17 在 Windows 上复现的两个图片预览问题：
 * 1. 缓存里已解码的图，load 先于换图重置触发，原图尺寸被清零，缩放只改百分比、图片不变（「被钉死」）；
 * 2. 小图放大上限卡在固定倍数，放不到能看清像素。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_NATURAL_ZOOM_SCALE } from "./zoomPanConstants";
import { MAX_ZOOM, PERCENT, ZOOM_BUTTON_FACTOR, type Size } from "./zoomPanMath";
import {
  NATURAL_SIZE,
  ZoomPanHarness,
  canvasImage,
  canvasViewport,
  sizeFrame,
  zoomLabel,
} from "./__fixtures__/zoomPanHarness";

/** 在 400×300 的视口里适应窗口时不缩小的小图。 */
const SMALL_SIZE: Size = { width: 100, height: 80 };
/** 一次滚到底的滚轮增量，足以越过任何放大上限。 */
const HUGE_ZOOM_IN_DELTA = -100000;

/** 模拟缓存里已解码的图：load 在重置 effect 之前就触发过了，之后不会再有 load。 */
function pretendImagesAlreadyDecoded(size: Size) {
  const proto = HTMLImageElement.prototype;
  vi.spyOn(proto, "complete", "get").mockReturnValue(true);
  vi.spyOn(proto, "naturalWidth", "get").mockReturnValue(size.width);
  vi.spyOn(proto, "naturalHeight", "get").mockReturnValue(size.height);
}

function imageWidth(): number {
  return parseFloat(canvasImage().style.width);
}

function zoomInButton(): HTMLElement {
  return screen.getByRole("button", { name: "preview.zoomIn" });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useZoomPan 原图尺寸与放大上限", () => {
  it("已解码的图没有 load 事件也能量出尺寸，缩放真的改变图片大小", () => {
    pretendImagesAlreadyDecoded(NATURAL_SIZE);
    const { rerender } = render(<ZoomPanHarness resetKey="a" />);
    sizeFrame();
    const fitted = imageWidth();
    expect(fitted).toBeGreaterThan(0);

    fireEvent.click(zoomInButton());
    expect(imageWidth()).toBeCloseTo(fitted * ZOOM_BUTTON_FACTOR);

    // 换图：重置回 100%，原图尺寸不被清零。
    rerender(<ZoomPanHarness resetKey="b" />);
    expect(imageWidth()).toBeCloseTo(fitted);
    fireEvent.click(zoomInButton());
    expect(imageWidth()).toBeCloseTo(fitted * ZOOM_BUTTON_FACTOR);
  });

  it("小图的放大上限按原图倍数算，不再卡在固定上限", () => {
    pretendImagesAlreadyDecoded(SMALL_SIZE);
    render(<ZoomPanHarness />);
    sizeFrame();

    fireEvent.wheel(canvasViewport(), { deltaY: HUGE_ZOOM_IN_DELTA });
    expect(MAX_NATURAL_ZOOM_SCALE).toBeGreaterThan(MAX_ZOOM);
    expect(zoomLabel()).toBe(`pic.png · ${MAX_NATURAL_ZOOM_SCALE * PERCENT}% · 0°`);
    expect(imageWidth()).toBe(SMALL_SIZE.width * MAX_NATURAL_ZOOM_SCALE);
    expect(zoomInButton()).toBeDisabled();
  });
});
