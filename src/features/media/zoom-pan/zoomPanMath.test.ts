import { describe, expect, it } from "vitest";
import { MAX_NATURAL_ZOOM_SCALE } from "./zoomPanConstants";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  VIEWPORT_EDGE_GUTTER,
  VIEWPORT_PADDING,
  anchorRatio,
  clampZoom,
  computeFittedSize,
  fitScale,
  innerViewportSize,
  isPannable,
  maxZoomForFit,
  nextMacWheelZoom,
  nextWheelZoom,
  normalizeRotation,
  resolveWheelAction,
  wheelPixelDelta,
  type WheelInput,
  zoomPercent,
} from "./zoomPanMath";

describe("zoomPanMath", () => {
  it("clamps zoom into range", () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(100)).toBe(MAX_ZOOM);
    expect(clampZoom(2)).toBe(2);
  });

  it("normalizes rotation into [0, 360)", () => {
    expect(normalizeRotation(0, -90)).toBe(270);
    expect(normalizeRotation(270, 90)).toBe(0);
  });

  it("formats zoom as rounded percent", () => {
    expect(zoomPercent(1.111)).toBe(111);
  });

  it("subtracts gutter from the frame", () => {
    expect(innerViewportSize({ width: 100, height: 4 })).toEqual({
      width: 100 - VIEWPORT_EDGE_GUTTER * 2,
      height: 0,
    });
  });

  it("fits without upscaling and swaps axes on quarter turns", () => {
    const viewport = { width: 200 + VIEWPORT_PADDING, height: 100 + VIEWPORT_PADDING };
    expect(computeFittedSize({ width: 0, height: 10 }, viewport, 0, 1)).toBeNull();
    const small = computeFittedSize({ width: 50, height: 20 }, viewport, 0, 1);
    expect(small?.imageWidth).toBe(50);
    const wide = computeFittedSize({ width: 400, height: 100 }, viewport, 0, 1);
    expect(wide?.imageWidth).toBe(200);
    expect(wide?.imageHeight).toBe(50);
    const turned = computeFittedSize({ width: 400, height: 100 }, viewport, 90, 2);
    expect(turned?.boundsWidth).toBe(turned?.imageHeight);
    expect(turned?.boundsHeight).toBe(turned?.imageWidth);
  });

  it("converts wheel deltas and zooms exponentially", () => {
    expect(wheelPixelDelta(3, 1, 500)).toBe(48);
    expect(wheelPixelDelta(1, 2, 500)).toBe(500);
    expect(wheelPixelDelta(7, 0, 500)).toBe(7);
    expect(nextWheelZoom(1, -100)).toBeCloseTo(Math.exp(0.1));
    expect(nextWheelZoom(MAX_ZOOM, -1000)).toBe(MAX_ZOOM);
  });

  it("lets small and large images zoom to a multiple of their natural size", () => {
    const viewport = { width: 200 + VIEWPORT_PADDING, height: 100 + VIEWPORT_PADDING };
    const ceiling = MAX_NATURAL_ZOOM_SCALE;
    expect(fitScale({ width: 0, height: 10 }, viewport, 0)).toBeNull();
    expect(maxZoomForFit(null)).toBe(MAX_ZOOM);
    // 小图适应窗口不缩小（fit = 1），上限按原图倍数算，高于固定的 MAX_ZOOM。
    const smallFit = fitScale({ width: 50, height: 20 }, viewport, 0);
    expect(smallFit).toBe(1);
    expect(maxZoomForFit(smallFit)).toBe(ceiling);
    expect(ceiling).toBeGreaterThan(MAX_ZOOM);
    // 大图适应窗口缩到 5%，上限放宽到足以看到原图同样倍数；旋转 90° 按互换后的宽高算。
    const largeFit = fitScale({ width: 4000, height: 1000 }, viewport, 0);
    expect(largeFit).toBeCloseTo(0.05);
    expect(maxZoomForFit(largeFit)).toBeCloseTo(ceiling / 0.05);
    expect(fitScale({ width: 1000, height: 4000 }, viewport, 90)).toBeCloseTo(0.05);
    expect(clampZoom(100, ceiling)).toBe(ceiling);
    expect(nextWheelZoom(MAX_ZOOM, -500, ceiling)).toBeCloseTo(MAX_ZOOM * Math.exp(0.5));
    expect(nextWheelZoom(ceiling, -1000, ceiling)).toBe(ceiling);
  });

  // 需求变更（用户 11-17 11:45）：纵向滚轮不带修饰键也缩放；横向滑动 / Shift + 滚轮平移。
  it("resolves wheel input into zoom or pan", () => {
    const page = { width: 400, height: 300 };
    const input = (init: Partial<WheelInput>): WheelInput => ({
      deltaX: 0,
      deltaY: 0,
      deltaMode: 0,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      ...init,
    });
    expect(resolveWheelAction(input({ deltaY: -100 }), page)).toEqual({
      kind: "zoom",
      pixelDelta: -100,
    });
    expect(resolveWheelAction(input({ deltaY: 3, deltaMode: 1 }), page)).toEqual({
      kind: "zoom",
      pixelDelta: 48,
    });
    expect(resolveWheelAction(input({ deltaY: -2, ctrlKey: true }), page)).toEqual({
      kind: "zoom",
      pixelDelta: -2,
    });
    expect(resolveWheelAction(input({ deltaX: 30, deltaY: 4 }), page)).toEqual({
      kind: "pan",
      dx: 30,
      dy: 0,
    });
    expect(resolveWheelAction(input({ deltaY: 50, shiftKey: true }), page)).toEqual({
      kind: "pan",
      dx: 50,
      dy: 0,
    });
    expect(resolveWheelAction(input({ deltaX: 1, deltaMode: 2, shiftKey: true }), page)).toEqual({
      kind: "pan",
      dx: 400,
      dy: 0,
    });
    expect(resolveWheelAction(input({}), page)).toEqual({ kind: "none" });
    expect(resolveWheelAction(input({ deltaX: 9, metaKey: true }), page)).toEqual({
      kind: "none",
    });
  });

  it("is pannable only when the padded image overflows a measured viewport", () => {
    const fitted = (bounds: number) => ({
      imageWidth: bounds,
      imageHeight: bounds,
      boundsWidth: bounds,
      boundsHeight: bounds,
    });
    const viewport = { width: 300, height: 300 };
    expect(isPannable(null, viewport)).toBe(false);
    expect(isPannable(fitted(300 - VIEWPORT_PADDING), viewport)).toBe(false);
    expect(isPannable(fitted(300 - VIEWPORT_PADDING + 1), viewport)).toBe(true);
    expect(isPannable(fitted(10), { width: 0, height: 0 })).toBe(false);
  });

  it("anchors to center when the image has no size", () => {
    expect(anchorRatio(10, 0, 0)).toBe(0.5);
    expect(anchorRatio(25, 0, 100)).toBe(0.25);
  });

  it("macOS: makes Cmd/Ctrl+wheel pinches responsive and caps a mouse notch (§45)", () => {
    expect(nextMacWheelZoom(1, -10, MAX_ZOOM)).toBeCloseTo(Math.exp(0.1));
    // 鼠标一格的大增量夹在 30 像素。
    expect(nextMacWheelZoom(1, -100, MAX_ZOOM)).toBeCloseTo(Math.exp(0.3));
    expect(nextMacWheelZoom(30, -30, 32)).toBe(32);
  });
});
