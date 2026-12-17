import { describe, expect, it } from "vitest";
import {
  composerMaxHeightPx,
  composerStopHeights,
  nearestStop,
  parseHeightStop,
  rubberBand,
  stopMaxHeightCss,
  stopMinHeightCss,
} from "./composerResizeStops";

describe("输入框拖动调高的档位（P-039）", () => {
  it("上限取 36rem 和 70vh 里小的那个", () => {
    expect(composerMaxHeightPx(16, 1200)).toBe(576);
    expect(composerMaxHeightPx(16, 600)).toBe(420);
  });

  it("档位按行升序，比上限矮的才出现，最后一档是上限", () => {
    const stops = composerStopHeights(24, 300);
    expect(stops.map((s) => s.stop)).toEqual([2.5, 4, 6, 9, "max"]);
    expect(stops.at(-1)).toEqual({ stop: "max", px: 300 });
    // 离上限不到半行的档并进最高一档，免得两档几乎一样高。
    expect(composerStopHeights(24, 440).map((s) => s.stop)).toEqual([2.5, 4, 6, 9, 13, "max"]);
  });

  it("松手落到最近的一档", () => {
    const stops = composerStopHeights(24, 540);
    expect(nearestStop(60, stops).stop).toBe(2.5);
    expect(nearestStop(150, stops).stop).toBe(6);
    expect(nearestStop(530, stops).stop).toBe("max");
  });

  it("超出上下限时按四分之一跟手", () => {
    expect(rubberBand(100, 60, 500)).toBe(100);
    expect(rubberBand(20, 60, 500)).toBe(50);
    expect(rubberBand(600, 60, 500)).toBe(525);
  });

  it("偏好值不认识时回默认档；默认档不写最小高度", () => {
    expect(parseHeightStop(undefined)).toBe(2.5);
    expect(parseHeightStop("7")).toBe(2.5);
    expect(parseHeightStop("13")).toBe(13);
    expect(parseHeightStop("max")).toBe("max");
    expect(stopMinHeightCss(2.5)).toBe("");
    expect(stopMinHeightCss(4)).toBe("calc(4 * 1.6em)");
    expect(stopMinHeightCss("max")).toBe("min(36rem, 70vh)");
  });

  it("一行模式（第二步）：只有允许的输入框在默认档下面多一档，编辑区固定一行", () => {
    expect(composerStopHeights(24, 300, true).map((s) => s.stop)).toEqual([
      "single",
      2.5,
      4,
      6,
      9,
      "max",
    ]);
    const stops = composerStopHeights(24, 540, true);
    expect(nearestStop(30, stops).stop).toBe("single");
    expect(nearestStop(45, stops).stop).toBe(2.5);
    expect(parseHeightStop("single", true)).toBe("single");
    expect(parseHeightStop("single")).toBe(2.5);
    expect(stopMinHeightCss("single")).toBe("1.6em");
    expect(stopMaxHeightCss("single")).toBe("1.6em");
    expect(stopMaxHeightCss(6)).toBe("min(36rem, 70vh)");
  });
});
