/**
 * 左右箭头固定在舞台两侧：位置只由舞台宽度决定，与图片尺寸无关；
 * 窄舞台下两个箭头不重叠；悬停热区按舞台宽度算，并且盖住整个箭头。
 */
import { describe, expect, it } from "vitest";
import {
  VIEWPORT_EDGE_GUTTER,
  computeFittedSize,
  innerViewportSize,
} from "../zoom-pan/zoomPanMath";
import {
  MEDIA_NAV_BUTTON_PX,
  MEDIA_NAV_EDGE_PX,
  MEDIA_NAV_HOT_ZONE_MIN_PX,
  MEDIA_NAV_HOT_ZONE_RATIO,
  MEDIA_NAV_PAIR_GAP_PX,
} from "./mediaViewerConstants";
import { mediaNavGeometry, mediaNavSideAt } from "./mediaViewerLayout";

const FRAME_WIDTH = 1000;
const FRAME_HEIGHT = 600;
/** 窄、宽、超宽、超小几种图片（原图尺寸）。 */
const IMAGE_SIZES = [
  { width: 300, height: 500 },
  { width: 800, height: 400 },
  { width: 12000, height: 80 },
  { width: 1, height: 1 },
];

describe("mediaNavGeometry：箭头固定在舞台两侧", () => {
  it("只接受舞台宽度一个参数，不再看图片宽度", () => {
    expect(mediaNavGeometry).toHaveLength(1);
  });

  it("同一舞台下，窄 / 宽 / 超宽 / 1×1 的图，prevLeft 与 nextLeft 完全相等", () => {
    const viewport = innerViewportSize({ width: FRAME_WIDTH, height: FRAME_HEIGHT });
    const frameWidth = viewport.width + VIEWPORT_EDGE_GUTTER * 2;
    const fittedWidths = IMAGE_SIZES.map(
      (size) => computeFittedSize(size, viewport, 0, 1)?.boundsWidth,
    );
    // 前提：这几张图适配后的宽度确实各不相同（旧设计下箭头会跟着移动）。
    expect(new Set(fittedWidths).size).toBe(IMAGE_SIZES.length);

    const results = IMAGE_SIZES.map(() => mediaNavGeometry(frameWidth));
    for (const result of results) {
      expect(result.prevLeft).toBe(results[0].prevLeft);
      expect(result.nextLeft).toBe(results[0].nextLeft);
    }
    expect(results[0].prevLeft).toBe(MEDIA_NAV_EDGE_PX);
    expect(results[0].nextLeft).toBe(frameWidth - MEDIA_NAV_EDGE_PX - MEDIA_NAV_BUTTON_PX);
  });

  it("左箭头离舞台左缘、右箭头离舞台右缘都是 MEDIA_NAV_EDGE_PX", () => {
    for (const width of [480, 1000, 1920, 3840]) {
      const { prevLeft, nextLeft } = mediaNavGeometry(width);
      expect(prevLeft).toBe(MEDIA_NAV_EDGE_PX);
      expect(width - (nextLeft + MEDIA_NAV_BUTTON_PX)).toBe(MEDIA_NAV_EDGE_PX);
    }
  });

  it("窄舞台（含 0 宽、1 宽）下两个箭头不重叠，至少隔开 MEDIA_NAV_PAIR_GAP_PX", () => {
    const tight = MEDIA_NAV_EDGE_PX * 2 + MEDIA_NAV_BUTTON_PX * 2 + MEDIA_NAV_PAIR_GAP_PX;
    for (const width of [0, 1, 40, 100, tight - 1, tight, tight + 1]) {
      const { prevLeft, nextLeft } = mediaNavGeometry(width);
      expect(nextLeft - (prevLeft + MEDIA_NAV_BUTTON_PX)).toBeGreaterThanOrEqual(
        MEDIA_NAV_PAIR_GAP_PX,
      );
    }
  });
});

describe("mediaNavSideAt：热区按舞台宽度算", () => {
  it("热区宽度以舞台宽度为基准（比例与下限沿用原常量）", () => {
    expect(mediaNavGeometry(FRAME_WIDTH).zone).toBe(FRAME_WIDTH * MEDIA_NAV_HOT_ZONE_RATIO);
    expect(mediaNavGeometry(100).zone).toBe(MEDIA_NAV_HOT_ZONE_MIN_PX);
  });

  it("左右两块热区各自盖住整个箭头：点箭头不会落空；舞台中间不属于任何一侧", () => {
    for (const width of [320, FRAME_WIDTH, 2560]) {
      const geometry = mediaNavGeometry(width);
      for (let x = geometry.prevLeft; x <= geometry.prevLeft + MEDIA_NAV_BUTTON_PX; x += 1) {
        expect(mediaNavSideAt(geometry, x)).toBe("prev");
      }
      for (let x = geometry.nextLeft; x <= geometry.nextLeft + MEDIA_NAV_BUTTON_PX; x += 1) {
        expect(mediaNavSideAt(geometry, x)).toBe("next");
      }
      expect(mediaNavSideAt(geometry, 0)).toBe("prev");
      expect(mediaNavSideAt(geometry, width)).toBe("next");
    }
    expect(mediaNavSideAt(mediaNavGeometry(FRAME_WIDTH), FRAME_WIDTH / 2)).toBeNull();
  });
});
