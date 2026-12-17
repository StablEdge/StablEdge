import { describe, expect, it } from "vitest";
import { currentRegion } from "./dataRegion";
import { nextSheetName, sheetNameError } from "./sheetNames";
import { colCharsToPx, colPxToChars, parseSizeInput, rowPtToPx, rowPxToPt } from "./sizeUnits";
import {
  colWidthOp,
  copyStyleOp,
  currentFreezeChoice,
  deleteColsOp,
  deleteRowsOp,
  freezeOp,
  insertColsOp,
  insertRowsOp,
  rangeStyleOps,
  replaceAllOp,
  rowHeightOp,
  sortOp,
} from "./toolOps";

const SEL = { r0: 4, c0: 2, r1: 7, c1: 4 }; // C5:E8

describe("插删行列", () => {
  it("行号转 1 基，数量按选区", () => {
    expect(insertRowsOp("s1", { from: 4, to: 7 })).toEqual({
      kind: "xlsx_insert_rows",
      sheet_id: "s1",
      start_row: 5,
      count: 4,
    });
    expect(deleteRowsOp("s1", { from: 0, to: 0 })).toMatchObject({ start_row: 1, count: 1 });
  });

  it("列用字母", () => {
    expect(insertColsOp("s1", { from: 2, to: 4 })).toMatchObject({ start_col: "C", count: 3 });
    expect(deleteColsOp("s1", { from: 26, to: 27 })).toMatchObject({ start_col: "AA", count: 2 });
  });
});

describe("冻结", () => {
  it("冻结窗格以活动格为界", () => {
    expect(freezeOp("s1", "panes", { row: 4, col: 2 })).toMatchObject({ rows: 4, cols: 2 });
    expect(freezeOp("s1", "firstRow", { row: 9, col: 9 })).toMatchObject({ rows: 1, cols: 0 });
    expect(freezeOp("s1", "firstCol", { row: 9, col: 9 })).toMatchObject({ rows: 0, cols: 1 });
    expect(freezeOp("s1", "none", { row: 9, col: 9 })).toMatchObject({ rows: 0, cols: 0 });
  });

  it("当前冻结方式", () => {
    expect(currentFreezeChoice(null)).toBe("none");
    expect(currentFreezeChoice({ rows: 0, cols: 0 })).toBe("none");
    expect(currentFreezeChoice({ rows: 1, cols: 0 })).toBe("firstRow");
    expect(currentFreezeChoice({ rows: 0, cols: 1 })).toBe("firstCol");
    expect(currentFreezeChoice({ rows: 4, cols: 2 })).toBe("panes");
  });
});

describe("列宽行高", () => {
  it("只带给了的字段", () => {
    expect(colWidthOp("s1", { from: 2, to: 3 }, { widthChars: 10.71 })).toEqual({
      kind: "xlsx_set_col_width",
      sheet_id: "s1",
      start_col: "C",
      end_col: "D",
      width: 10.71,
    });
    expect(rowHeightOp("s1", { from: 8, to: 8 }, { hidden: true })).toEqual({
      kind: "xlsx_set_row_height",
      sheet_id: "s1",
      start_row: 9,
      end_row: 9,
      hidden: true,
    });
  });

  it("字符宽和像素互换（稿 4、5 的两个例子）", () => {
    expect(colPxToChars(80)).toBe(10.71);
    expect(colPxToChars(106)).toBe(14.43);
    expect(colCharsToPx(10.71)).toBe(80);
    expect(colPxToChars(3)).toBe(0);
  });

  it("磅和像素互换", () => {
    expect(rowPxToPt(36)).toBe(27);
    expect(rowPtToPx(27)).toBe(36);
    expect(rowPxToPt(10_000)).toBe(409);
  });

  it("输入框数字", () => {
    expect(parseSizeInput(" 10.5 ", 255)).toBe(10.5);
    expect(parseSizeInput("", 255)).toBeNull();
    expect(parseSizeInput("-1", 255)).toBeNull();
    expect(parseSizeInput("256", 255)).toBeNull();
    expect(parseSizeInput("1e2", 255)).toBeNull();
  });
});

describe("样式和格式刷", () => {
  it("每个选区块一条，空补丁不发", () => {
    const ops = rangeStyleOps("s1", [SEL, { r0: 0, c0: 0, r1: 0, c1: 0 }], { bold: true });
    expect(ops.map((op) => op.range)).toEqual(["C5:E8", "A1"]);
    expect(rangeStyleOps("s1", [SEL], {})).toEqual([]);
  });

  it("同表不带源表，跨表带", () => {
    const source = { sheetId: "s1", range: { r0: 0, c0: 0, r1: 0, c1: 7 } };
    expect(copyStyleOp(source, { sheetId: "s1", range: SEL })).toEqual({
      kind: "xlsx_copy_range_style",
      sheet_id: "s1",
      target_range: "C5:E8",
      source_range: "A1:H1",
    });
    expect(copyStyleOp(source, { sheetId: "s2", range: SEL })).toMatchObject({
      sheet_id: "s2",
      source_sheet_id: "s1",
    });
  });
});

describe("排序和替换", () => {
  it("排序键用绝对列字母", () => {
    const op = sortOp(
      "s1",
      { r0: 0, c0: 0, r1: 39, c1: 7 },
      [
        { col: 5, descending: true },
        { col: 0, descending: false },
      ],
      true,
    );
    expect(op).toEqual({
      kind: "xlsx_sort_range",
      sheet_id: "s1",
      range: "A1:H40",
      keys: [
        { col: "F", descending: true },
        { col: "A", descending: false },
      ],
      has_header: true,
    });
  });

  it("整个工作簿替换时不带表和区域", () => {
    const all = replaceAllOp({ sheetId: null, range: SEL }, "a", "b", {
      matchCase: false,
      wholeCell: true,
    });
    expect(all).toEqual({
      kind: "xlsx_replace_text",
      find: "a",
      replace: "b",
      match_case: false,
      whole_cell: true,
    });
    const inSheet = replaceAllOp({ sheetId: "s1", range: SEL }, "a", "b", {
      matchCase: true,
      wholeCell: false,
    });
    expect(inSheet).toMatchObject({ sheet_id: "s1", range: "C5:E8" });
  });
});

describe("工作表名", () => {
  it("和 Excel 同样的规则", () => {
    expect(sheetNameError("", [])).toBe("empty");
    expect(sheetNameError("x".repeat(32), [])).toBe("tooLong");
    expect(sheetNameError("x".repeat(31), [])).toBeNull();
    expect(sheetNameError("a/b", [])).toBe("badChar");
    expect(sheetNameError("a[1]", [])).toBe("badChar");
    expect(sheetNameError("'a", [])).toBe("quote");
    expect(sheetNameError("a'", [])).toBe("quote");
    expect(sheetNameError("a'b", [])).toBeNull();
    expect(sheetNameError("HISTORY", [])).toBe("reserved");
    expect(sheetNameError("Data", ["data", "Sum"])).toBe("duplicate");
  });

  it("默认名跳过已占用的", () => {
    expect(nextSheetName(["Data", "Sum", "Sheet3"])).toBe("Sheet4");
    expect(nextSheetName(["Sheet1", "SHEET2"])).toBe("Sheet3");
    expect(nextSheetName(["Sheet3", "x"])).toBe("Sheet4");
  });
});

describe("连续数据区", () => {
  const filled = new Set(["0,0", "0,1", "1,0", "1,1", "2,2", "5,5"]);
  const isFilled = (r: number, c: number) => filled.has(`${r},${c}`);
  const bounds = { rowCount: 100, colCount: 30 };

  it("对角相邻也算连着", () => {
    expect(currentRegion({ row: 0, col: 0 }, isFilled, bounds)).toEqual({
      r0: 0,
      c0: 0,
      r1: 2,
      c1: 2,
    });
  });

  it("孤立的格只有自己", () => {
    expect(currentRegion({ row: 5, col: 5 }, isFilled, bounds)).toEqual({
      r0: 5,
      c0: 5,
      r1: 5,
      c1: 5,
    });
  });

  it("不越过表格边界", () => {
    const all = () => true;
    expect(currentRegion({ row: 1, col: 1 }, all, { rowCount: 3, colCount: 2 })).toEqual({
      r0: 0,
      c0: 0,
      r1: 2,
      c1: 1,
    });
  });
});
