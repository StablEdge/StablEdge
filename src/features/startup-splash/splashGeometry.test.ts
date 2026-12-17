import { describe, expect, it } from "vitest";
import { FOLD_GRID } from "../../shared/ui/foldSwallowConstants";
import { SPLASH_CELLS, cellLevel } from "./splashCells";
import { SPLASH_CELL_CSS_PX, SPLASH_FILL_LEVELS, SPLASH_TIMELINE } from "./splashConstants";
import { computeSplashLayout, coversView, fieldRect, snapCss } from "./splashGeometry";
import { SPLASH_VIDEO } from "./splashVideo";

describe("splash 布局", () => {
  it("一格 16 CSS 像素，125% / 150% 下也是整数个设备像素", () => {
    for (const dpr of [1, 1.25, 1.5, 1.75, 2]) {
      const layout = computeSplashLayout(1280, 800, dpr);
      expect(layout.cellCss).toBe(SPLASH_CELL_CSS_PX);
      expect(Number.isInteger(layout.cellDevPx)).toBe(true);
      expect(Number.isInteger(layout.mark.x * dpr)).toBe(true);
      expect(Number.isInteger(layout.mark.y * dpr)).toBe(true);
    }
  });

  it("snapCss 找最近的整数设备像素位置", () => {
    expect(snapCss(10.4, 1)).toBe(10);
    expect((snapCss(10, 1.25) * 1.25) % 1).toBe(0);
  });

  it("标志中心在窗口的水平中线、44% 高度附近", () => {
    const layout = computeSplashLayout(1920, 1080, 1);
    expect(layout.centerX).toBe(960);
    expect(Math.abs(layout.centerY - 1080 * 0.44)).toBeLessThanOrEqual(1);
  });

  it("只有 1440 一档：常见窗口盖得满，4K 100% 盖不满（调用方虚化四边）", () => {
    const covers = (w: number, h: number, dpr = 1) =>
      coversView(fieldRect(computeSplashLayout(w, h, dpr), SPLASH_VIDEO), w, h);
    expect(SPLASH_VIDEO.src).toMatch(/splash-field-1440/);
    expect(covers(1280, 800, 1.25)).toBe(true);
    expect(covers(1920, 1080)).toBe(true);
    expect(covers(2560, 1440, 1.5)).toBe(true);
    expect(covers(3840, 2160)).toBe(false);
  });
});

describe("splash 格子", () => {
  it("31 格，位置和折纸分块直接取自 FOLD_GRID", () => {
    expect(SPLASH_CELLS).toHaveLength(31);
    for (const cell of SPLASH_CELLS) expect(FOLD_GRID[cell.row][cell.col]).not.toBe(".");
  });

  it("填格从透明分 5 档跳到实，落版时全部满档", () => {
    for (const cell of SPLASH_CELLS) {
      expect(cellLevel(cell, 0)).toBe(0);
      expect(cellLevel(cell, SPLASH_TIMELINE.end)).toBe(SPLASH_FILL_LEVELS);
    }
  });
});
