import { describe, expect, it } from "vitest";

import type { XlsxSelection } from "../interaction/selectionTypes";
import { XLSX_FILL_MODE, XLSX_OP_FILL_RANGE } from "./constants";
import {
  fillDragAt,
  fillHandleRect,
  fillPlan,
  fillSource,
  rectContainsPoint,
  selectionOfRange,
} from "./fillHandle";

const SOURCE = { r0: 1, c0: 1, r1: 2, c1: 2 }; // B2:C3

function selection(overrides: Partial<XlsxSelection> = {}): XlsxSelection {
  return { ...selectionOfRange(SOURCE), ...overrides };
}

describe("fillSource", () => {
  it("only offers a handle for a single cells-mode block without an object", () => {
    expect(fillSource(selection())).toEqual(SOURCE);
    expect(fillSource(selection({ mode: "rows" }))).toBeNull();
    expect(fillSource(selection({ object: { objectId: "o1" } }))).toBeNull();
    expect(fillSource(selection({ ranges: [SOURCE, SOURCE] }))).toBeNull();
  });
});

describe("fillHandleRect", () => {
  it("centres the handle on the bottom-right corner", () => {
    const rect = fillHandleRect({ x: 10, y: 20, w: 50, h: 30 }, 6);
    expect(rect).toEqual({ x: 57, y: 47, w: 6, h: 6 });
    expect(rectContainsPoint(rect, 60, 50)).toBe(true);
    expect(rectContainsPoint(rect, 56, 50)).toBe(false);
  });
});

describe("fillDragAt", () => {
  it("extends along the axis the pointer overshoots more (rows win ties)", () => {
    expect(fillDragAt(SOURCE, { row: 6, col: 3 })).toEqual({
      kind: "extend",
      target: { r0: 1, c0: 1, r1: 6, c1: 2 },
    });
    expect(fillDragAt(SOURCE, { row: 3, col: 7 })).toEqual({
      kind: "extend",
      target: { r0: 1, c0: 1, r1: 2, c1: 7 },
    });
    expect(fillDragAt(SOURCE, { row: 0, col: 0 })).toEqual({
      kind: "extend",
      target: { r0: 0, c0: 1, r1: 2, c1: 2 },
    });
  });

  it("does nothing on the corner cell and clears when dragged back inside", () => {
    expect(fillDragAt(SOURCE, { row: 2, col: 2 })).toEqual({ kind: "none" });
    expect(fillDragAt(SOURCE, { row: 1, col: 2 })).toEqual({
      kind: "clear",
      clear: { r0: 2, c0: 1, r1: 2, c1: 2 },
      keep: { r0: 1, c0: 1, r1: 1, c1: 2 },
    });
    expect(fillDragAt(SOURCE, { row: 2, col: 1 })).toEqual({
      kind: "clear",
      clear: { r0: 1, c0: 2, r1: 2, c1: 2 },
      keep: { r0: 1, c0: 1, r1: 2, c1: 1 },
    });
  });
});

describe("fillPlan", () => {
  it("sends one fill op and selects the whole target", () => {
    const plan = fillPlan("s1", SOURCE, fillDragAt(SOURCE, { row: 5, col: 2 }), false);
    expect(plan?.ops).toEqual([
      {
        kind: XLSX_OP_FILL_RANGE,
        sheet_id: "s1",
        source: "B2:C3",
        target: "B2:C6",
        mode: XLSX_FILL_MODE.AUTO,
      },
    ]);
    expect(plan?.select).toEqual({ r0: 1, c0: 1, r1: 5, c1: 2 });
  });

  it("uses series mode when Ctrl is held on release", () => {
    const plan = fillPlan("s1", SOURCE, fillDragAt(SOURCE, { row: 5, col: 2 }), true);
    expect(plan?.ops[0]).toMatchObject({ mode: XLSX_FILL_MODE.SERIES });
  });

  it("clears the dragged-back part with one range-values op", () => {
    const plan = fillPlan("s1", SOURCE, fillDragAt(SOURCE, { row: 1, col: 2 }), false);
    expect(plan?.ops).toEqual([
      { kind: "xlsx_set_range_values", sheet_id: "s1", range: "B3:C3", values: [[""]] },
    ]);
    expect(plan?.select).toEqual({ r0: 1, c0: 1, r1: 1, c1: 2 });
  });

  it("returns null when nothing changes", () => {
    expect(fillPlan("s1", SOURCE, { kind: "none" }, false)).toBeNull();
  });
});
