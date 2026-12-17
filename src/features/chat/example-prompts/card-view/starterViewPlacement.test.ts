import { describe, expect, it } from "vitest";
import {
  STARTER_VIEW_ANCHOR_GAP_PX,
  STARTER_VIEW_DEFAULT_HEIGHT,
  STARTER_VIEW_DEFAULT_WIDTH,
  STARTER_VIEW_EDGE_GAP_PX,
  STARTER_VIEW_MAX_HEIGHT,
  STARTER_VIEW_MAX_WIDTH,
  STARTER_VIEW_MIN_HEIGHT,
  STARTER_VIEW_MIN_WIDTH,
} from "./starterViewConstants";
import {
  STARTER_VIEW_PLACEMENT_MODE,
  clampStarterViewSize,
  placeStarterView,
} from "./starterViewPlacement";

const ROOMY = { width: 1600, height: 1200 };
const SIZE = { width: 400, height: 500 };
const GAP = STARTER_VIEW_EDGE_GAP_PX;

describe("clampStarterViewSize", () => {
  it("没给尺寸用缺省，给了就夹到契约上下限", () => {
    expect(clampStarterViewSize(null, ROOMY)).toEqual({
      width: STARTER_VIEW_DEFAULT_WIDTH,
      height: STARTER_VIEW_DEFAULT_HEIGHT,
    });
    expect(clampStarterViewSize({ width: 10, height: 10 }, ROOMY)).toEqual({
      width: STARTER_VIEW_MIN_WIDTH,
      height: STARTER_VIEW_MIN_HEIGHT,
    });
    expect(clampStarterViewSize({ width: 5000, height: 5000 }, ROOMY)).toEqual({
      width: STARTER_VIEW_MAX_WIDTH,
      height: STARTER_VIEW_MAX_HEIGHT,
    });
    expect(clampStarterViewSize({ width: Number.NaN, height: 300 }, ROOMY)).toEqual({
      width: STARTER_VIEW_DEFAULT_WIDTH,
      height: 300,
    });
  });

  it("窗口太小时按窗口减去四边留白收窄，不出窗口", () => {
    const viewport = { width: 300, height: 200 };
    expect(clampStarterViewSize({ width: 600, height: 600 }, viewport)).toEqual({
      width: viewport.width - GAP * 2,
      height: viewport.height - GAP * 2,
    });
  });
});

describe("placeStarterView", () => {
  it("卡片上方放得下：向上弹，水平对齐卡片中线", () => {
    const anchor = { left: 600, top: 900, width: 200 };
    const placed = placeStarterView(anchor, SIZE, ROOMY);
    expect(placed.mode).toBe(STARTER_VIEW_PLACEMENT_MODE.ABOVE);
    expect(placed.top).toBe(anchor.top - STARTER_VIEW_ANCHOR_GAP_PX - SIZE.height);
    expect(placed.left).toBe(anchor.left + anchor.width / 2 - SIZE.width / 2);
  });

  it("卡片贴着窗口边：水平方向夹回窗口内", () => {
    const left = placeStarterView({ left: 0, top: 900, width: 100 }, SIZE, ROOMY);
    expect(left.left).toBe(GAP);
    const right = placeStarterView({ left: ROOMY.width - 50, top: 900, width: 50 }, SIZE, ROOMY);
    expect(right.left).toBe(ROOMY.width - GAP - SIZE.width);
  });

  it("上方放不下：在窗口内居中", () => {
    const viewport = { width: 1000, height: 800 };
    const placed = placeStarterView({ left: 100, top: 200, width: 200 }, SIZE, viewport);
    expect(placed.mode).toBe(STARTER_VIEW_PLACEMENT_MODE.CENTER);
    expect(placed.left).toBe((viewport.width - SIZE.width) / 2);
    expect(placed.top).toBe((viewport.height - SIZE.height) / 2);
  });

  it("任何情况下四边都至少留出边距", () => {
    const viewport = { width: 360, height: 300 };
    const huge = { width: STARTER_VIEW_MAX_WIDTH, height: STARTER_VIEW_MAX_HEIGHT };
    const placed = placeStarterView({ left: 0, top: 0, width: 360 }, huge, viewport);
    expect(placed.left).toBeGreaterThanOrEqual(GAP);
    expect(placed.top).toBeGreaterThanOrEqual(GAP);
    expect(placed.left + placed.width).toBeLessThanOrEqual(viewport.width - GAP);
    expect(placed.top + placed.height).toBeLessThanOrEqual(viewport.height - GAP);
  });
});
