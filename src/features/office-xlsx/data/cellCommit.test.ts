import { describe, expect, it } from "vitest";
import { BLOCK_PENDING } from "./blockCacheTypes";
import { cellEditText, clampToExtent, clearRangesOps, commitCellOps } from "./cellCommit";

const cell = { c: 0, s: 0, t: "n" as const, v: "1,000" };

describe("cellCommit", () => {
  it("编辑原文：公式带 =，有编辑原值取原值，没加载或空格是空串", () => {
    expect(cellEditText({ ...cell, f: "SUM(A1:A3)" })).toBe("=SUM(A1:A3)");
    expect(cellEditText({ ...cell, e: "1000" })).toBe("1000");
    expect(cellEditText(cell)).toBe("1,000");
    expect(cellEditText(null)).toBe("");
    expect(cellEditText(BLOCK_PENDING)).toBe("");
  });

  it("提交一格写活动格；Ctrl+Enter 用 1×1 填满选区", () => {
    expect(commitCellOps("1", { row: 1, col: 2 }, "=A1*2", null)).toEqual([
      { kind: "xlsx_set_range_values", sheet_id: "1", range: "C2", values: [["=A1*2"]] },
    ]);
    expect(commitCellOps("1", { row: 0, col: 0 }, "x", { r0: 0, c0: 0, r1: 9, c1: 1 })).toEqual([
      { kind: "xlsx_set_range_values", sheet_id: "1", range: "A1:B10", values: [["x"]] },
    ]);
  });

  it("Delete 夹到用到范围，范围外的选区不发", () => {
    const extent = { rowCount: 10, colCount: 3 };
    expect(clampToExtent({ r0: 0, c0: 0, r1: 1_048_575, c1: 16_383 }, extent)).toEqual({
      r0: 0,
      c0: 0,
      r1: 9,
      c1: 2,
    });
    expect(
      clearRangesOps(
        "1",
        [
          { r0: 2, c0: 1, r1: 3, c1: 1 },
          { r0: 20, c0: 0, r1: 30, c1: 0 },
        ],
        extent,
      ),
    ).toEqual([{ kind: "xlsx_set_range_values", sheet_id: "1", range: "B3:B4", values: [[""]] }]);
  });
});
