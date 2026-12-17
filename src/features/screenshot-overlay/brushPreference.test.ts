// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { STORAGE_KEY } from "../../platform/storage";
import { brushDiameterCssPx, loadMosaicBrush, saveMosaicBrush } from "./brushPreference";
import { DEFAULT_MOSAIC_BRUSH, MOSAIC_BRUSH } from "./constants";

afterEach(() => localStorage.clear());

describe("涂抹马赛克笔触档记忆", () => {
  it("没记过时用中档，记过后沿用上次选的", () => {
    expect(loadMosaicBrush()).toBe(DEFAULT_MOSAIC_BRUSH);
    expect(DEFAULT_MOSAIC_BRUSH).toBe(MOSAIC_BRUSH.MEDIUM);
    saveMosaicBrush(MOSAIC_BRUSH.LARGE);
    expect(loadMosaicBrush()).toBe(MOSAIC_BRUSH.LARGE);
  });

  it("存的值不认识时回到中档", () => {
    localStorage.setItem(STORAGE_KEY.SE_SCREENSHOT_MOSAIC_BRUSH_V1, "huge");
    expect(loadMosaicBrush()).toBe(MOSAIC_BRUSH.MEDIUM);
  });

  it("三档直径由小到大", () => {
    const sizes = [MOSAIC_BRUSH.SMALL, MOSAIC_BRUSH.MEDIUM, MOSAIC_BRUSH.LARGE].map(
      brushDiameterCssPx,
    );
    expect(sizes).toEqual([16, 28, 48]);
  });
});
