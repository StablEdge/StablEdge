import { describe, expect, it } from "vitest";
import { FILL_MAX_CELLS, fillDirection, parseFillRange, planFillRange } from "./xlsx-fill-range.mjs";
import { FILL_CELL_TYPE } from "./xlsx-fill-series.mjs";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { columnLabel } from "./xlsx-xml.mjs";

function errorCodeOf(run) {
  try {
    run();
  } catch (error) {
    return error.code;
  }
  return null;
}

function reader(cells) {
  return (row, col) => cells[`${columnLabel(col)}${row}`] ?? { type: FILL_CELL_TYPE.EMPTY, value: null };
}

describe("parseFillRange / fillDirection", () => {
  it("normalizes reversed corners (rows 1-based, cols 0-based)", () => {
    expect(parseFillRange("b2:a1")).toEqual({ top: 1, left: 0, bottom: 2, right: 1 });
    expect(parseFillRange("$C$3")).toEqual({ top: 3, left: 2, bottom: 3, right: 2 });
  });

  it("rejects targets that do not contain the source or grow two ways", () => {
    const source = parseFillRange("B2:B3");
    expect(errorCodeOf(() => fillDirection(source, parseFillRange("C2:C9")))).toBe(
      OFFICE_WORKER_ERROR.OP_INVALID,
    );
    expect(() => fillDirection(source, parseFillRange("B2:C9"))).toThrow(/one direction/);
  });

  it("detects axis, direction and count", () => {
    const source = parseFillRange("B2:B3");
    expect(fillDirection(source, parseFillRange("B1:B3"))).toEqual({
      axis: "rows",
      backward: true,
      count: 1,
    });
    expect(fillDirection(source, parseFillRange("B2:E3"))).toEqual({
      axis: "cols",
      backward: false,
      count: 3,
    });
    expect(fillDirection(source, source).count).toBe(0);
  });
});

describe("planFillRange", () => {
  it("fills each column downward and copies styles from the matching source cell", () => {
    const writes = planFillRange({
      source: "A1:B2",
      target: "A1:B4",
      readCell: reader({
        A1: { type: FILL_CELL_TYPE.NUMBER, value: 1 },
        A2: { type: FILL_CELL_TYPE.NUMBER, value: 2 },
        B1: { type: FILL_CELL_TYPE.TEXT, value: "Mon" },
        B2: { type: FILL_CELL_TYPE.TEXT, value: "Tue" },
      }),
    });
    expect(writes.map((w) => [`${columnLabel(w.col)}${w.row}`, w.value])).toEqual([
      ["A3", 3],
      ["A4", 4],
      ["B3", "Wed"],
      ["B4", "Thu"],
    ]);
    expect(writes[0].styleFrom).toEqual({ row: 1, col: 0 });
    expect(writes[1].styleFrom).toEqual({ row: 2, col: 0 });
  });

  it("shifts relative references when filling a formula to the left", () => {
    const writes = planFillRange({
      source: "C1",
      target: "A1:C1",
      readCell: reader({ C1: { type: FILL_CELL_TYPE.FORMULA, value: "4", formula: "C2*$D$1" } }),
    });
    expect(writes.map((w) => [`${columnLabel(w.col)}${w.row}`, w.formula])).toEqual([
      ["B1", "B2*$D$1"],
      ["A1", "A2*$D$1"],
    ]);
  });

  it("uses the injected formula translator", () => {
    const calls = [];
    planFillRange({
      source: "A1",
      target: "A1:A2",
      readCell: reader({ A1: { type: FILL_CELL_TYPE.FORMULA, value: "1", formula: "B1" } }),
      translateFormula: (formula, dRow, dCol) => {
        calls.push([formula, dRow, dCol]);
        return formula;
      },
    });
    expect(calls).toEqual([["B1", 1, 0]]);
  });

  it("refuses fills above the cell limit instead of truncating", () => {
    const target = `A1:A${FILL_MAX_CELLS + 2}`;
    expect(errorCodeOf(() => planFillRange({ source: "A1", target, readCell: reader({}) }))).toBe(
      OFFICE_WORKER_ERROR.OP_INVALID,
    );
  });
});
