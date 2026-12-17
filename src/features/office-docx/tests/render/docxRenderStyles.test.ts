import { describe, expect, it } from "vitest";

import {
  cellBorderColorOf,
  cellBorderStyle,
  colorValue,
  diagonalStroke,
  fontSizeValue,
  primaryRunStyleOf,
  textAlignValue,
  twipsStyle,
} from "../../ui/docxRenderStyles";

describe("docxRenderStyles", () => {
  it("selects the largest run style and keeps the fallback font", () => {
    expect(
      primaryRunStyleOf(
        [
          { style: { fontFamily: null, sizeHalfPt: 20 } },
          { style: { fontFamily: "宋体", sizeHalfPt: 28 } },
        ],
        "等线",
      ),
    ).toEqual({ fontFamily: "宋体", latinFontFamily: "宋体", sizeHalfPt: 28 });

    expect(primaryRunStyleOf([], "等线")).toEqual({
      fontFamily: "等线",
      latinFontFamily: "等线",
      sizeHalfPt: undefined,
    });
  });

  it("carries the primary run's latin slot font for latin-line metrics", () => {
    expect(
      primaryRunStyleOf(
        [{ style: { fontFamily: "Times New Roman", latinFontFamily: "Calibri", sizeHalfPt: 22 } }],
        "等线",
      ),
    ).toEqual({ fontFamily: "Times New Roman", latinFontFamily: "Calibri", sizeHalfPt: 22 });
  });

  it("converts document values without inventing missing styles", () => {
    expect(fontSizeValue(22)).toBe("11pt");
    expect(fontSizeValue(null)).toBeUndefined();
    expect(colorValue("112233")).toBe("#112233");
    expect(colorValue(null)).toBeUndefined();
    expect(twipsStyle(1440)).toBe("96px");
    expect(twipsStyle(undefined)).toBeUndefined();
  });

  it("maps paragraph alignment to browser alignment", () => {
    expect(textAlignValue("left")).toBe("left");
    expect(textAlignValue("center")).toBe("center");
    expect(textAlignValue("right")).toBe("right");
    expect(textAlignValue("both")).toBe("justify");
    expect(textAlignValue("distribute")).toBe("justify");
  });

  it("uses a document border color fallback and rejects invisible borders", () => {
    const fallback = cellBorderColorOf({
      borderTop: { color: null, sizeEighthPt: 8, style: "single" },
      borderRight: { color: "445566", sizeEighthPt: 8, style: "single" },
    });

    expect(fallback).toBe("445566");
    expect(cellBorderStyle({ color: null, sizeEighthPt: 4, style: "single" }, fallback)).toBe(
      "0.75pt solid #445566",
    );
    expect(
      cellBorderStyle({ color: "000000", sizeEighthPt: 8, style: "none" }, fallback),
    ).toBeUndefined();
    expect(
      cellBorderStyle({ color: "000000", sizeEighthPt: null, style: "single" }, fallback),
    ).toBeUndefined();
  });

  it("converts diagonal border width from points to CSS pixels", () => {
    expect(diagonalStroke({ color: "123456", sizeEighthPt: 16, style: "single" }, null)).toEqual({
      color: "#123456",
      widthPx: 8 / 3,
    });
    expect(diagonalStroke({ color: "123456", sizeEighthPt: 8, style: "nil" }, null)).toBeNull();
  });
});
