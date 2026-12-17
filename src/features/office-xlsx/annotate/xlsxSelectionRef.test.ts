import { describe, expect, it } from "vitest";

import { xlsxRangeLocator, xlsxRangeReference } from "./xlsxSelectionRef";

const sheet = { sheetId: "2", name: "销售" };
const base = { sheet, totalRows: 100, totalCols: 26 };

describe("xlsxRangeLocator", () => {
  it("单格标成 cell，行列转 1 基", () => {
    const loc = xlsxRangeLocator({
      ...base,
      mode: "cell",
      range: { minRow: 4, maxRow: 4, minCol: 1, maxCol: 1 },
    });
    expect(loc).toEqual({
      kind: "xlsx",
      sheetId: "2",
      sheetName: "销售",
      mode: "cell",
      startRow: 5,
      startCol: 2,
      endRow: 5,
      endCol: 2,
    });
  });

  it("拖出的多格是 range", () => {
    const loc = xlsxRangeLocator({
      ...base,
      mode: "cell",
      range: { minRow: 0, maxRow: 9, minCol: 0, maxCol: 2 },
    });
    expect(loc.mode).toBe("range");
    expect([loc.startRow, loc.startCol, loc.endRow, loc.endCol]).toEqual([1, 1, 10, 3]);
  });

  it("按行头选且铺满整行才是 row，否则退回 range", () => {
    const full = { minRow: 2, maxRow: 3, minCol: 0, maxCol: 25 };
    expect(xlsxRangeLocator({ ...base, mode: "row", range: full }).mode).toBe("row");
    expect(xlsxRangeLocator({ ...base, mode: "cell", range: full }).mode).toBe("range");
    const partial = { ...full, maxCol: 10 };
    expect(xlsxRangeLocator({ ...base, mode: "row", range: partial }).mode).toBe("range");
  });

  it("按列头选且铺满整列才是 column", () => {
    const full = { minRow: 0, maxRow: 99, minCol: 3, maxCol: 3 };
    expect(xlsxRangeLocator({ ...base, mode: "column", range: full }).mode).toBe("column");
    const partial = { ...full, maxRow: 50 };
    expect(xlsxRangeLocator({ ...base, mode: "column", range: partial }).mode).toBe("range");
  });
});

describe("xlsxRangeReference", () => {
  it("引用带表名 + A1 区域标签、工作区相对路径和选区文字", () => {
    const ref = xlsxRangeReference({
      ...base,
      mode: "cell",
      range: { minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 },
      path: "D:\\ws\\data\\report.xlsx",
      workspaceRoot: "D:\\ws",
      text: "a\tb\nc\td",
    });
    expect(ref.kind).toBe("xlsx");
    expect(ref.label).toBe("销售 A1:B2");
    expect(ref.fileName).toBe("report.xlsx");
    expect(ref.text).toBe("a\tb\nc\td");
    expect(ref.locator).toMatchObject({ kind: "xlsx", sheetId: "2", mode: "range" });
  });
});
