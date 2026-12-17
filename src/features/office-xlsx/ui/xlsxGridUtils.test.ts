import { describe, expect, it } from "vitest";
import { filterColumnValues, fontStackCss, rowSizeList, visibleRowIndexes } from "./xlsxGridUtils";
import type { XlsxSheet } from "../model/xlsxModel";

const sheet: XlsxSheet = {
  sheetId: "1",
  name: "Sheet1",
  rows: 5,
  cols: 2,
  cells: [],
  autoFilter: { startRow: 0, endRow: 4, startCol: 0, endCol: 1 },
  defaultRowHeightPx: 20,
  rowHeights: [{ rowIndex: 2, heightPx: 40 }],
};

const values = new Map([
  ["A1", "区域"],
  ["A2", "华东"],
  ["A3", "华南"],
  ["A4", "华东"],
  ["A5", ""],
]);

describe("visibleRowIndexes", () => {
  it("returns all rows when no filter is active", () => {
    expect(visibleRowIndexes(5, sheet, values, new Map())).toEqual([0, 1, 2, 3, 4]);
  });

  it("hides data rows whose cell value is not allowed, keeping the header", () => {
    const filters = new Map([[0, new Set(["华东"])]]);
    expect(visibleRowIndexes(5, sheet, values, filters)).toEqual([0, 1, 3]);
  });

  it("matches blank cells with the empty string entry", () => {
    const filters = new Map([[0, new Set([""])]]);
    expect(visibleRowIndexes(5, sheet, values, filters)).toEqual([0, 4]);
  });

  it("ignores filters without an autoFilter range", () => {
    const noFilterSheet = { ...sheet, autoFilter: null };
    const filters = new Map([[0, new Set(["华东"])]]);
    expect(visibleRowIndexes(5, noFilterSheet, values, filters)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("filterColumnValues", () => {
  it("collects unique data-area values including blanks", () => {
    expect(filterColumnValues(sheet, values, 0)).toEqual(["华东", "华南", ""]);
  });
});

describe("rowSizeList", () => {
  it("uses explicit row heights and falls back to the sheet default", () => {
    expect(rowSizeList(sheet, 4, [70, 70])).toEqual([20, 20, 40, 20]);
  });

  it("expands rows containing wrapped text that overflows the column", () => {
    const wrapSheet: XlsxSheet = {
      ...sheet,
      rowHeights: [],
      cells: [
        // 4 个 CJK 字符 ≈ 4 × 14.67px ≈ 59px，列宽 70 - 16 padding = 54px → 2 行
        { ref: "A1", value: "区域代码", style: { wrapText: true, fontSize: 11 } },
        { ref: "A2", value: "R01", style: { wrapText: false } },
      ],
    };
    const sizes = rowSizeList(wrapSheet, 3, [70, 70]);
    expect(sizes[0]).toBeGreaterThan(20);
    expect(sizes[1]).toBe(20);
  });

  it("keeps explicit heights even for wrapped rows", () => {
    const wrapSheet: XlsxSheet = {
      ...sheet,
      rowHeights: [{ rowIndex: 0, heightPx: 26 }],
      cells: [{ ref: "A1", value: "很长的换行文本内容超出列宽", style: { wrapText: true } }],
    };
    expect(rowSizeList(wrapSheet, 1, [70, 70])[0]).toBe(26);
  });
});

describe("fontStackCss", () => {
  it("builds a stack with the EA and SimSun fallbacks", () => {
    expect(fontStackCss("Calibri", null)).toBe("Calibri, SimSun");
    expect(fontStackCss("宋体", "宋体")).toBe('"宋体", SimSun');
    expect(fontStackCss("Microsoft YaHei", "等线")).toBe('"Microsoft YaHei", "等线", SimSun');
  });

  it("returns SimSun-only stack when nothing is specified", () => {
    expect(fontStackCss(null, null)).toBe("SimSun");
  });
});
