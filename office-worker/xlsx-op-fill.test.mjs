import { describe, expect, it } from "vitest";
import { XLSX_OP_FILL_RANGE, cellsOfWrites, fillCellOf, inputOfFill } from "./xlsx-op-fill.mjs";
import { FILL_CELL_TYPE } from "./xlsx-fill-series.mjs";
import { lookupXlsxOp } from "./xlsx-op-registry.mjs";
import { INPUT_KIND } from "./xlsx-range-input.mjs";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";

const SHEET = "s1";

function errorCodeOf(run) {
  try {
    run();
  } catch (error) {
    return error.code;
  }
  return null;
}

/** 块编码的格子，按 0 基 "r:c" 取。 */
function ctxOf(cells, extra = {}) {
  return {
    resolveSheetId: (ref) => ref,
    readCell: (sheetId, r, c) => (sheetId === SHEET ? (cells[`${r}:${c}`] ?? null) : null),
    ...extra,
  };
}

function inputsOf(plan) {
  const out = [];
  for (let dr = 0; dr <= plan.range.r1 - plan.range.r0; dr += 1) {
    for (let dc = 0; dc <= plan.range.c1 - plan.range.c0; dc += 1) out.push(plan.inputAt(dr, dc));
  }
  return out;
}

describe("fillCellOf", () => {
  it("maps encoded block cells to fill source cells", () => {
    expect(fillCellOf(null).type).toBe(FILL_CELL_TYPE.EMPTY);
    expect(fillCellOf({ t: "s", v: "" }).type).toBe(FILL_CELL_TYPE.EMPTY);
    expect(fillCellOf({ t: "n", v: "1.5", n: 1.5 })).toEqual({ type: FILL_CELL_TYPE.NUMBER, value: 1.5 });
    expect(fillCellOf({ t: "d", v: "2024/1/31", n: 45322 })).toEqual({ type: FILL_CELL_TYPE.DATE, value: 45322 });
    expect(fillCellOf({ t: "b", v: "TRUE", n: 1 })).toEqual({ type: FILL_CELL_TYPE.BOOL, value: true });
    expect(fillCellOf({ t: "s", v: "Item 7" })).toEqual({ type: FILL_CELL_TYPE.TEXT, value: "Item 7" });
    expect(fillCellOf({ t: "n", v: "3", n: 3, f: "A1+1" })).toEqual({
      type: FILL_CELL_TYPE.FORMULA,
      value: 3,
      formula: "A1+1",
    });
  });
});

describe("inputOfFill", () => {
  it("keeps text as text and formulas as formulas", () => {
    expect(inputOfFill({ type: FILL_CELL_TYPE.TEXT, value: "=x" })).toEqual({ kind: INPUT_KIND.TEXT, text: "=x" });
    expect(inputOfFill({ type: FILL_CELL_TYPE.NUMBER, value: 4 })).toEqual({ kind: INPUT_KIND.NUMBER, text: "4" });
    expect(inputOfFill({ type: FILL_CELL_TYPE.BOOL, value: false })).toEqual({ kind: INPUT_KIND.BOOL, value: false });
    expect(inputOfFill({ type: FILL_CELL_TYPE.FORMULA, value: 1, formula: "B2*2" }).kind).toBe(INPUT_KIND.FORMULA);
    expect(inputOfFill({ type: FILL_CELL_TYPE.EMPTY, value: null }).kind).toBe(INPUT_KIND.EMPTY);
  });

  it("returns null for an empty plan", () => {
    expect(cellsOfWrites(SHEET, [])).toBeNull();
  });
});

describe("xlsx_fill_range handler", () => {
  const handler = lookupXlsxOp(XLSX_OP_FILL_RANGE);

  it("is registered as a cells-scope op", () => {
    expect(handler?.scope).toBe("cells");
  });

  it("extends an arithmetic series downwards into the new cells only", () => {
    const ctx = ctxOf({ "0:0": { t: "n", v: "1", n: 1 }, "1:0": { t: "n", v: "3", n: 3 } });
    const plan = handler.cells({ kind: XLSX_OP_FILL_RANGE, sheet_id: SHEET, source: "A1:A2", target: "A1:A5" }, ctx);
    expect(plan.sheetId).toBe(SHEET);
    expect(plan.range).toEqual({ r0: 2, c0: 0, r1: 4, c1: 0 });
    expect(inputsOf(plan).map((input) => input.text)).toEqual(["5", "7", "9"]);
  });

  it("fills to the left and shifts relative formula refs", () => {
    const ctx = ctxOf({ "0:3": { t: "n", v: "2", n: 2, f: "D2*2" } });
    const plan = handler.cells({ kind: XLSX_OP_FILL_RANGE, sheet_id: SHEET, source: "D1", target: "B1:D1" }, ctx);
    expect(plan.range).toEqual({ r0: 0, c0: 1, r1: 0, c1: 2 });
    expect(inputsOf(plan).map((input) => input.formula)).toEqual(["B2*2", "C2*2"]);
  });

  it("carries the style index of the source cell each target copies", () => {
    const ctx = ctxOf({ "0:0": { s: 5, t: "d", v: "2024/1/31", n: 45322 }, "1:0": { s: 6, t: "d", v: "2024/2/1", n: 45323 } });
    const plan = handler.cells({ kind: XLSX_OP_FILL_RANGE, sheet_id: SHEET, source: "A1:A2", target: "A1:A5" }, ctx);
    expect([0, 1, 2].map((dr) => plan.styleAt(dr, 0))).toEqual([5, 6, 5]);
    const bare = handler.cells(
      { kind: XLSX_OP_FILL_RANGE, sheet_id: SHEET, source: "A1", target: "A1:A2" },
      ctxOf({ "0:0": { t: "n", v: "1", n: 1 } }),
    );
    expect(bare.styleAt(0, 0)).toBeNull();
    const valuesOnly = handler.cells(
      { kind: XLSX_OP_FILL_RANGE, sheet_id: SHEET, source: "A1:A2", target: "A1:A3", content: "values_only" },
      ctx,
    );
    expect(valuesOnly.styleAt(0, 0)).toBeNull();
  });

  it("refuses formats-only fills (needs a structural op)", () => {
    const op = { kind: XLSX_OP_FILL_RANGE, sheet_id: SHEET, source: "A1", target: "A1:A3", content: "formats_only" };
    expect(errorCodeOf(() => handler.cells(op, ctxOf({})))).toBe(OFFICE_WORKER_ERROR.OP_UNSUPPORTED);
  });

  it("rejects unknown modes, a no-op target and a ctx without readCell", () => {
    const op = { kind: XLSX_OP_FILL_RANGE, sheet_id: SHEET, source: "A1", target: "A1:A3" };
    expect(errorCodeOf(() => handler.cells({ ...op, mode: "nope" }, ctxOf({})))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(errorCodeOf(() => handler.cells({ ...op, target: "A1" }, ctxOf({})))).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect(errorCodeOf(() => handler.cells(op, { resolveSheetId: (ref) => ref }))).toBe(
      OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
    );
  });
});
