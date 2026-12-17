import { describe, expect, it } from "vitest";
import {
  MAX_ROW,
  REF_AXIS,
  REF_CHANGE,
  quoteSheetName,
  renameSheetInFormula,
  shiftFormulaForChange,
  shiftIndex,
  shiftRangeText,
  shiftSpan,
  shiftSqref,
  translateFormula,
  unquoteSheetName,
} from "./xlsx-ref-shift.mjs";

const rows = (mode, start, count, sheet = "Sheet1") => ({ sheet, axis: REF_AXIS.ROW, mode, start, count });
const cols = (mode, start, count, sheet = "Sheet1") => ({ sheet, axis: REF_AXIS.COL, mode, start, count });

describe("插入行", () => {
  it("插入点及以下的引用后移，区间跨过插入点时撑大，整列和插入点以上的整行不动", () => {
    const formula = "A1+A3+$B$5+SUM(A2:A4)+SUM(A3:A4)+A:A+2:2";
    expect(shiftFormulaForChange(formula, "Sheet1", rows(REF_CHANGE.INSERT, 3, 2))).toBe(
      "A1+A5+$B$7+SUM(A2:A6)+SUM(A5:A6)+A:A+2:2",
    );
  });

  it("只动指向被改表的引用：别的表上的公式按前缀判断，表名不分大小写", () => {
    const formula = "A3+Sheet1!A3+'Sheet1'!B4+sheet1!C3";
    expect(shiftFormulaForChange(formula, "Sheet2", rows(REF_CHANGE.INSERT, 3, 1))).toBe(
      "A3+Sheet1!A4+'Sheet1'!B5+sheet1!C4",
    );
  });

  it("整行区间撑大；字符串、外部工作簿、三维引用、已有的 #REF! 原样保留", () => {
    const change = rows(REF_CHANGE.INSERT, 4, 2);
    expect(shiftFormulaForChange("SUM(3:5)", "Sheet1", change)).toBe("SUM(3:7)");
    expect(shiftFormulaForChange('"A4"&A4&[1]Sheet1!A4', "Sheet1", change)).toBe('"A4"&A6&[1]Sheet1!A4');
    expect(shiftFormulaForChange("SUM(Sheet1:Sheet3!A4)+#REF!", "Sheet1", change)).toBe("SUM(Sheet1:Sheet3!A4)+#REF!");
  });

  it("函数名里的字母数字不当成引用", () => {
    expect(shiftFormulaForChange("LOG10(A3)+ATAN2(A3,1)", "Sheet1", rows(REF_CHANGE.INSERT, 1, 1))).toBe(
      "LOG10(A4)+ATAN2(A4,1)",
    );
  });

  it("中文表名前缀也能识别", () => {
    expect(shiftFormulaForChange("数据!B2*2", "汇总", rows(REF_CHANGE.INSERT, 1, 1, "数据"))).toBe("数据!B3*2");
  });

  it("后移越过表格上限时变 null", () => {
    expect(shiftIndex(MAX_ROW, rows(REF_CHANGE.INSERT, 1, 1))).toBeNull();
    expect(shiftIndex(5, rows(REF_CHANGE.INSERT, 6, 1))).toBe(5);
  });
});

describe("删除行", () => {
  it("被删的单格变 #REF!，区间收缩，全被删的区间变 #REF!，前缀保留", () => {
    const formula = "A2+A3+A5+SUM(A1:A10)+SUM(A3:A4)+SUM(A4:A6)+Sheet1!B4";
    expect(shiftFormulaForChange(formula, "Sheet1", rows(REF_CHANGE.DELETE, 3, 2))).toBe(
      "A2+#REF!+A3+SUM(A1:A8)+SUM(#REF!)+SUM(A3:A4)+Sheet1!#REF!",
    );
  });

  it("shiftSpan 的四种情况", () => {
    const change = rows(REF_CHANGE.DELETE, 3, 2);
    expect(shiftSpan(1, 2, change)).toEqual([1, 2]);
    expect(shiftSpan(5, 9, change)).toEqual([3, 7]);
    expect(shiftSpan(3, 4, change)).toBeNull();
    expect(shiftSpan(2, 3, change)).toEqual([2, 2]);
  });
});

describe("插删列", () => {
  it("插入列：列号后移，区间撑大，整列区间整体后移，整行不动", () => {
    const formula = "A1+B1+$C$2+SUM(A1:C1)+B:D+1:1";
    expect(shiftFormulaForChange(formula, "Sheet1", cols(REF_CHANGE.INSERT, 2, 1))).toBe(
      "A1+C1+$D$2+SUM(A1:D1)+C:E+1:1",
    );
  });

  it("删除列：被删的列变 #REF!，整列区间收缩", () => {
    expect(shiftFormulaForChange("A1+B1+C1+SUM(A:C)", "Sheet1", cols(REF_CHANGE.DELETE, 2, 1))).toBe(
      "A1+#REF!+B1+SUM(A:B)",
    );
  });
});

describe("区域地址", () => {
  it("sqref 里被删掉的区域去掉，其余平移", () => {
    expect(shiftSqref("A1:B2 D5 C3:C4", rows(REF_CHANGE.DELETE, 3, 2))).toBe("A1:B2 D3");
    expect(shiftSqref("C3:C4", rows(REF_CHANGE.DELETE, 3, 2))).toBe("");
  });

  it("单个地址平移，被删返回 null，不是地址原样返回", () => {
    expect(shiftRangeText("B5", rows(REF_CHANGE.INSERT, 5, 1))).toBe("B6");
    expect(shiftRangeText("B5", cols(REF_CHANGE.DELETE, 2, 1))).toBeNull();
    expect(shiftRangeText("not-a-ref", rows(REF_CHANGE.INSERT, 1, 1))).toBe("not-a-ref");
  });
});

describe("改名", () => {
  it("引用旧表名的前缀全部换掉，按需加引号；名字只是前缀相同的表不动", () => {
    const formula = "Sheet1!A1+'Sheet1'!B2+Sheet10!A1+sheet1!C3";
    expect(renameSheetInFormula(formula, "Sheet1", "My Data")).toBe(
      "'My Data'!A1+'My Data'!B2+Sheet10!A1+'My Data'!C3",
    );
    expect(renameSheetInFormula("Sheet1!A1:B2", "Sheet1", "汇总")).toBe("汇总!A1:B2");
    expect(renameSheetInFormula("'It''s'!A1", "It's", "B")).toBe("B!A1");
  });

  it("表名引号的往返", () => {
    expect(quoteSheetName("It's")).toBe("'It''s'");
    expect(quoteSheetName("A1")).toBe("'A1'");
    expect(quoteSheetName("Data_2024")).toBe("Data_2024");
    expect(unquoteSheetName("'It''s'")).toBe("It's");
  });
});

describe("整块搬动（排序）", () => {
  it("相对引用按偏移移动，带 $ 的部分不动", () => {
    expect(translateFormula("A1+$A$1+A$1+$A1+SUM(B2:B3)", 2, 1)).toBe("B3+$A$1+B$1+$A3+SUM(C4:C5)");
  });

  it("移出表格边界的引用变 #REF!；偏移为 0 原样返回", () => {
    expect(translateFormula("A1", -1, 0)).toBe("#REF!");
    expect(translateFormula("a1+B2", 0, 0)).toBe("a1+B2");
  });
});
