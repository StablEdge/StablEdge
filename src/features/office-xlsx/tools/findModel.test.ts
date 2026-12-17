import { describe, expect, it } from "vitest";
import type { XlsxFindHit, XlsxSheetMeta } from "../../../generated/commands";
import {
  activeCellPrefill,
  findQuery,
  hitLocation,
  hitSelection,
  sameCell,
  stepFromCell,
  stepIndex,
} from "./findModel";
import { neighborSheet, visibleSheets } from "./useXlsxSheetActions";

const hit = (sheetId: string, r: number, c: number): XlsxFindHit => ({ sheetId, r, c });
const order = ["s1", "s2"];
const hits = [hit("s1", 0, 1), hit("s1", 3, 0), hit("s2", 1, 1)];

describe("findQuery", () => {
  it("searches one sheet or the whole workbook by values", () => {
    const one = findQuery("x", { matchCase: true, wholeCell: false }, "s1");
    expect(one).toMatchObject({ kind: "find", sheetId: "s1", matchCase: true, lookIn: "values" });
    expect(findQuery("x", { matchCase: false, wholeCell: true }, null)).toMatchObject({
      sheetId: null,
      wholeCell: true,
    });
  });
});

describe("stepping", () => {
  it("starts after the active cell, not on it", () => {
    expect(stepFromCell(hits, hit("s1", 0, 1), 1, order)).toBe(1);
    expect(stepFromCell(hits, hit("s1", 0, 0), 1, order)).toBe(0);
    expect(stepFromCell(hits, hit("s2", 5, 0), 1, order)).toBe(0);
  });

  it("goes backwards from the active cell and wraps", () => {
    expect(stepFromCell(hits, hit("s2", 0, 0), -1, order)).toBe(1);
    expect(stepFromCell(hits, hit("s1", 0, 0), -1, order)).toBe(2);
  });

  it("returns -1 with no hits and wraps by index", () => {
    expect(stepFromCell([], hit("s1", 0, 0), 1, order)).toBe(-1);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(0, -1, 3)).toBe(2);
  });

  it("compares cells by sheet, row and column", () => {
    expect(sameCell(hits[0], "s1", 0, 1)).toBe(true);
    expect(sameCell(hits[0], "s2", 0, 1)).toBe(false);
    expect(sameCell(undefined, "s1", 0, 1)).toBe(false);
  });
});

describe("hit display and selection", () => {
  it("quotes sheet names that need it", () => {
    expect(hitLocation(hit("s1", 2, 1), "Data")).toBe("Data!B3");
    expect(hitLocation(hit("s1", 0, 0), "My Data")).toBe("'My Data'!A1");
    expect(hitLocation(hit("s1", 0, 0), "it's")).toBe("'it''s'!A1");
  });

  it("selects exactly the hit cell", () => {
    const sel = hitSelection(hit("s1", 4, 2));
    expect(sel.ranges).toEqual([{ r0: 4, c0: 2, r1: 4, c1: 2 }]);
    expect(sel.active).toEqual({ row: 4, col: 2 });
    expect(sel.mode).toBe("cells");
  });

  it("prefills only short single-line text", () => {
    expect(activeCellPrefill("abc", 10)).toBe("abc");
    expect(activeCellPrefill("  ", 10)).toBeNull();
    expect(activeCellPrefill("a\nb", 10)).toBeNull();
    expect(activeCellPrefill("x".repeat(11), 10)).toBeNull();
  });
});

describe("sheet neighbors", () => {
  const sheets: XlsxSheetMeta[] = [
    { sheetId: "a", name: "A", visibility: "visible" },
    { sheetId: "h", name: "H", visibility: "hidden" },
    { sheetId: "b", name: "B", visibility: "visible" },
  ];

  it("skips hidden sheets and prefers the right neighbor", () => {
    expect(visibleSheets(sheets).map((s) => s.sheetId)).toEqual(["a", "b"]);
    expect(neighborSheet(sheets, "a")).toBe("b");
    expect(neighborSheet(sheets, "b")).toBe("a");
    expect(neighborSheet(sheets, "zz")).toBeNull();
  });
});
