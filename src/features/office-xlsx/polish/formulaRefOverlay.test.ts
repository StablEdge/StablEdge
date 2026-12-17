import { describe, expect, it } from "vitest";

import type { XlsxHit } from "../ui/gridTypes";
import { XLSX_MAX_COL_INDEX, XLSX_MAX_ROW_INDEX } from "./constants";
import {
  formulaTextSegments,
  pointAnchorOf,
  pointRange,
  pointSheetName,
  refsOnShownSheet,
} from "./formulaRefOverlay";

const hit = (area: XlsxHit["area"], row: number, col: number): XlsxHit => ({
  area,
  row,
  col,
  pane: "main",
});

describe("refsOnShownSheet", () => {
  it("keeps unprefixed refs only on the editing sheet and matches names case-insensitively", () => {
    const text = "=A1+Data!B2+'my sheet'!C3";
    expect(refsOnShownSheet(text, "Sheet1", "Sheet1").map((t) => t.text)).toEqual(["A1"]);
    expect(refsOnShownSheet(text, "Sheet1", "DATA").map((t) => t.text)).toEqual(["Data!B2"]);
    expect(refsOnShownSheet(text, "Sheet1", "My Sheet").map((t) => t.text)).toEqual([
      "'my sheet'!C3",
    ]);
  });

  it("ignores plain text", () => {
    expect(refsOnShownSheet("A1+B2", "Sheet1", "Sheet1")).toEqual([]);
  });
});

describe("pointSheetName", () => {
  it("omits the prefix on the editing sheet", () => {
    expect(pointSheetName("Sheet1", "sheet1")).toBeNull();
    expect(pointSheetName("Sheet1", "Data")).toBe("Data");
  });
});

describe("pointAnchorOf / pointRange", () => {
  it("maps cells, row headers and column headers", () => {
    expect(pointAnchorOf(hit("cell", 3, 2))).toEqual({ pos: { row: 3, col: 2 }, axis: "cell" });
    expect(pointAnchorOf(hit("rowHeader", 4, -1))?.axis).toBe("rows");
    expect(pointAnchorOf(hit("colHeader", -1, 5))?.axis).toBe("cols");
    expect(pointAnchorOf(hit("corner", -1, -1))).toBeNull();
    expect(pointAnchorOf(hit("object", 0, 0))).toBeNull();
  });

  it("normalizes drags and spans whole rows or columns", () => {
    expect(pointRange({ row: 5, col: 3 }, { row: 1, col: 1 }, "cell")).toEqual({
      r0: 1,
      c0: 1,
      r1: 5,
      c1: 3,
    });
    expect(pointRange({ row: 4, col: 0 }, { row: 2, col: 0 }, "rows")).toEqual({
      r0: 2,
      c0: 0,
      r1: 4,
      c1: XLSX_MAX_COL_INDEX,
    });
    expect(pointRange({ row: 0, col: 1 }, { row: 0, col: 3 }, "cols")).toEqual({
      r0: 0,
      c0: 1,
      r1: XLSX_MAX_ROW_INDEX,
      c1: 3,
    });
  });
});

describe("formulaTextSegments", () => {
  it("splits refs out with their colour index and keeps the rest", () => {
    expect(formulaTextSegments("=SUM(A1:B2)+A1")).toEqual([
      { text: "=SUM(", colorIndex: null },
      { text: "A1:B2", colorIndex: 0 },
      { text: ")+", colorIndex: null },
      { text: "A1", colorIndex: 1 },
    ]);
    expect(formulaTextSegments("plain")).toEqual([{ text: "plain", colorIndex: null }]);
  });
});
