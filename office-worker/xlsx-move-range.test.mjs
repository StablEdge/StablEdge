import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import {
  isOverwritten,
  movedPosition,
  planMoveRange,
  rectText,
  rewriteFormulaForMove,
  splitSqrefForMove,
} from "./xlsx-move-range.mjs";

const plan = (source, destCell, extra = {}) => planMoveRange({ sheetName: "Sheet1", source, destCell, ...extra });

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return null;
}

describe("planMoveRange", () => {
  it("computes the destination rectangle and offset (1-based rows and cols)", () => {
    const p = plan("B2:D9", "F12");
    expect(p.src).toEqual({ top: 2, left: 2, bottom: 9, right: 4 });
    expect(p.dest).toEqual({ top: 12, left: 6, bottom: 19, right: 8 });
    expect([p.dRow, p.dCol, p.noop]).toEqual([10, 4, false]);
    expect(p.destSheetName).toBe("Sheet1");
  });

  it("flags moving onto itself as a no-op, but not across sheets", () => {
    expect(plan("B2:C3", "B2").noop).toBe(true);
    expect(plan("B2:C3", "B2", { destSheetName: "Sheet2" }).noop).toBe(false);
  });

  it("rejects bad addresses, range destinations and out-of-bounds moves", () => {
    expect(codeOf(() => plan("B2:", "A1"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => plan("B2", "C3:D4"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => plan("A1:A3", "A1048575"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => plan("A1:B1", "XFD1"))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => planMoveRange({ source: "A1", destCell: "B1" }))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });

  it("rejects moves that cut through merged cells, but lets merges inside the source travel", () => {
    expect(codeOf(() => plan("B2:C3", "F2", { sourceMerges: ["C3:D3"] }))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(codeOf(() => plan("B2:C3", "F2", { sourceMerges: ["G3:H3"] }))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(plan("B2:C3", "C2", { sourceMerges: ["B2:C2"] }).dest).toEqual({ top: 2, left: 3, bottom: 3, right: 4 });
    const cross = { destSheetName: "Sheet2", sourceMerges: ["B2:C2"], destMerges: ["A1:F1"] };
    expect(codeOf(() => plan("B2:C3", "B1", cross))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("rewriteFormulaForMove", () => {
  const p = plan("A1:B2", "D5");

  it("moves references that lie entirely in the source, ignoring $", () => {
    expect(rewriteFormulaForMove("=A1+$B$2+SUM(A1:B2)", "Sheet1", "Sheet1", p)).toBe("=D5+$E$6+SUM(D5:E6)");
  });

  it("leaves references that only partly touch the source", () => {
    expect(rewriteFormulaForMove("=SUM(A1:C3)+C1", "Sheet1", "Sheet1", p)).toBe("=SUM(A1:C3)+C1");
  });

  it("turns references to overwritten cells into #REF!", () => {
    expect(rewriteFormulaForMove("=E6+SUM(D5:E5)+F7", "Sheet1", "Sheet1", p)).toBe("=#REF!+SUM(#REF!)+F7");
  });

  it("only touches references to the moved sheet, case-insensitively", () => {
    expect(rewriteFormulaForMove("=A1+sheet1!A1+Other!A1", "Other", "Other", p)).toBe("=A1+sheet1!D5+Other!A1");
  });

  it("keeps the move inside the overlap when source and destination overlap", () => {
    const shift = plan("A1:A3", "A2");
    expect(rewriteFormulaForMove("=A1+A3+A4", "Sheet1", "Sheet1", shift)).toBe("=A2+A4+#REF!");
  });

  it("handles moves to another sheet from both sides", () => {
    const cross = plan("A1:B2", "C3", { destSheetName: "My Sheet" });
    // 留在 Sheet1 的公式：被搬走的引用补上新表前缀
    expect(rewriteFormulaForMove("=A1+B5", "Sheet1", "Sheet1", cross)).toBe("='My Sheet'!C3+B5");
    // 搬到新表的格子：指向源区的跟着走（同表不写前缀），指向原表其他格的补原表前缀
    expect(rewriteFormulaForMove("=A1+B5+'My Sheet'!Z9", "Sheet1", "My Sheet", cross)).toBe("=C3+Sheet1!B5+'My Sheet'!Z9");
    // 别的表引用新表被覆盖的格
    expect(rewriteFormulaForMove("='My Sheet'!D4", "Other", "Other", cross)).toBe("='My Sheet'!#REF!");
  });

  it("skips strings, external refs and defined names without a host", () => {
    expect(rewriteFormulaForMove('="A1"&[1]Sheet1!A1&A1', "Sheet1", "Sheet1", p)).toBe('="A1"&[1]Sheet1!A1&D5');
    expect(rewriteFormulaForMove("Sheet1!$A$1:$B$2", null, null, p)).toBe("Sheet1!$D$5:$E$6");
    expect(rewriteFormulaForMove("A1", null, null, p)).toBe("A1");
  });

  it("moves whole columns only when the source spans whole columns", () => {
    const colMove = plan("A1:A1048576", "C1");
    expect(rewriteFormulaForMove("=SUM(A:A)+SUM(B:B)", "Sheet1", "Sheet1", colMove)).toBe("=SUM(C:C)+SUM(B:B)");
    expect(rewriteFormulaForMove("=SUM(A:A)", "Sheet1", "Sheet1", p)).toBe("=SUM(A:A)");
  });
});

describe("cell and area helpers", () => {
  const p = plan("B2:C3", "E2");

  it("maps source cells to their destination", () => {
    expect(movedPosition(2, 2, p)).toEqual({ row: 2, col: 5 });
    expect(movedPosition(4, 2, p)).toBeNull();
  });

  it("detects overwritten areas on the destination sheet only", () => {
    expect(isOverwritten("Sheet1", { top: 2, left: 5, bottom: 3, right: 6 }, p)).toBe(true);
    expect(isOverwritten("Sheet2", { top: 2, left: 5, bottom: 2, right: 5 }, p)).toBe(false);
    expect(isOverwritten("Sheet1", { top: 2, left: 4, bottom: 2, right: 5 }, p)).toBe(false);
  });

  it("splits sqref into kept, moved and dropped parts", () => {
    expect(splitSqrefForMove("B2:C2 E3 A1:H9 G5", "Sheet1", p)).toEqual({ keep: ["A1:H9", "G5"], moved: ["E2:F2"] });
    expect(splitSqrefForMove("B2", "Sheet2", p)).toEqual({ keep: ["B2"], moved: [] });
  });

  it("formats rectangles", () => {
    expect(rectText({ top: 3, left: 27, bottom: 3, right: 27 })).toBe("AA3");
    expect(rectText({ top: 1, left: 1, bottom: 2, right: 2 })).toBe("A1:B2");
  });
});
