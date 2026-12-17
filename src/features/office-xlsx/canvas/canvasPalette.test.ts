// @vitest-environment jsdom
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import { readForcedCanvasPalette } from "../polish/forcedColorsPalette";
import type { XlsxCanvasPalette } from "./canvasPalette";
import {
  readCanvasPalette,
  refreshPalette,
  type XlsxCanvasPalette as ThemeCanvasPalette,
} from "./canvasTheme";

/** 配色字段下沉到 canvasPalette，断开 canvasTheme ↔ polish/forcedColorsPalette 的循环。 */
describe("XlsxCanvasPalette 下沉为叶子模块", () => {
  afterEach(() => {
    refreshPalette();
  });

  it("canvasTheme 仍按原名导出同一个类型，高对比配色返回的也是它", () => {
    expectTypeOf<ThemeCanvasPalette>().toEqualTypeOf<XlsxCanvasPalette>();
    expectTypeOf(readCanvasPalette).returns.toEqualTypeOf<XlsxCanvasPalette>();
    expectTypeOf(readForcedCanvasPalette).returns.toEqualTypeOf<XlsxCanvasPalette | null>();
  });

  it("平时（非高对比）读主题配色：字段齐全，照画填充色", () => {
    refreshPalette();
    const palette = readCanvasPalette();
    expect(palette.drawCellFills).toBe(true);
    expect(palette.drawDataBars).toBe(true);
    expect(palette.refColors.length).toBeGreaterThan(0);
    expect(palette.activeBorderPx).toBeGreaterThan(0);
  });
});
