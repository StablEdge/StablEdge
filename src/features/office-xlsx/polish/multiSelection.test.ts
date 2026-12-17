import { describe, expect, it } from "vitest";
import {
  appendRange,
  canCopyRanges,
  canCutRanges,
  cycleActiveCell,
  disjointRanges,
  headerSpans,
  uniqueCellCount,
} from "./multiSelection";

const r = (r0: number, c0: number, r1: number, c1: number) => ({ r0, c0, r1, c1 });
const MOCKUP = [r(2, 4, 7, 4), r(4, 6, 9, 6), r(12, 4, 13, 6)];

describe("appendRange", () => {
  it("normalizes the new range and makes it active", () => {
    const out = appendRange([r(0, 0, 0, 0)], r(5, 3, 2, 1));
    expect(out.ranges).toEqual([r(0, 0, 0, 0), r(2, 1, 5, 3)]);
    expect(out.activeRange).toBe(1);
    expect(out.check).toEqual({ ok: true });
  });

  it("refuses to grow past the limit", () => {
    const many = Array.from({ length: 512 }, (_, i) => r(i, 0, i, 0));
    const out = appendRange(many, r(600, 0, 600, 0));
    expect(out.ranges).toHaveLength(512);
    expect(out.check).toEqual({ ok: false, error: "too_many_ranges" });
  });
});

describe("counting and header spans", () => {
  it("counts the mockup selection as 18 cells", () => {
    expect(uniqueCellCount(MOCKUP)).toBe(18);
  });

  it("counts overlapping cells once", () => {
    expect(uniqueCellCount([r(0, 0, 1, 1), r(1, 1, 2, 2)])).toBe(7);
    expect(uniqueCellCount([r(0, 0, 9, 9), r(2, 2, 3, 3)])).toBe(100);
  });

  it("splits overlaps into disjoint rectangles and merges equal bands", () => {
    expect(disjointRanges([r(0, 0, 1, 1), r(1, 1, 2, 2)])).toEqual([
      r(0, 0, 0, 1),
      r(1, 0, 1, 2),
      r(2, 1, 2, 2),
    ]);
    expect(disjointRanges([r(0, 0, 3, 0), r(0, 2, 3, 2)])).toEqual([r(0, 0, 3, 0), r(0, 2, 3, 2)]);
    expect(disjointRanges([])).toEqual([]);
  });

  it("merges header spans that touch or overlap", () => {
    expect(headerSpans(MOCKUP, "cols")).toEqual([{ start: 4, end: 6 }]);
    expect(headerSpans(MOCKUP, "rows")).toEqual([
      { start: 2, end: 9 },
      { start: 12, end: 13 },
    ]);
  });
});

describe("cut and copy checks", () => {
  it("allows cutting a single range only", () => {
    expect(canCutRanges([r(0, 0, 1, 1)])).toEqual({ ok: true });
    expect(canCutRanges(MOCKUP)).toEqual({ ok: false, error: "cut_multi_ranges" });
  });

  it("allows copying ranges that share rows or columns", () => {
    expect(canCopyRanges([r(0, 0, 4, 0), r(0, 3, 4, 5)])).toEqual({ ok: true });
    expect(canCopyRanges([r(0, 2, 0, 3), r(5, 2, 9, 3)])).toEqual({ ok: true });
    expect(canCopyRanges(MOCKUP)).toEqual({ ok: false, error: "copy_ranges_shape" });
  });
});

describe("cycleActiveCell", () => {
  const ranges = [r(0, 0, 1, 1), r(3, 3, 3, 3)];

  it("Enter walks down, then to the next column, then to the next range, then wraps", () => {
    expect(cycleActiveCell(ranges, 0, { row: 0, col: 0 }, "down", false)).toEqual({
      activeRange: 0,
      active: { row: 1, col: 0 },
    });
    expect(cycleActiveCell(ranges, 0, { row: 1, col: 0 }, "down", false)).toEqual({
      activeRange: 0,
      active: { row: 0, col: 1 },
    });
    expect(cycleActiveCell(ranges, 0, { row: 1, col: 1 }, "down", false)).toEqual({
      activeRange: 1,
      active: { row: 3, col: 3 },
    });
    expect(cycleActiveCell(ranges, 1, { row: 3, col: 3 }, "down", false)).toEqual({
      activeRange: 0,
      active: { row: 0, col: 0 },
    });
  });

  it("Tab walks right first; Shift goes backwards into the previous range's last cell", () => {
    expect(cycleActiveCell(ranges, 0, { row: 0, col: 1 }, "right", false)).toEqual({
      activeRange: 0,
      active: { row: 1, col: 0 },
    });
    expect(cycleActiveCell(ranges, 0, { row: 1, col: 0 }, "right", true)).toEqual({
      activeRange: 0,
      active: { row: 0, col: 1 },
    });
    expect(cycleActiveCell(ranges, 0, { row: 0, col: 0 }, "down", true)).toEqual({
      activeRange: 1,
      active: { row: 3, col: 3 },
    });
  });

  it("leaves an empty selection untouched", () => {
    expect(cycleActiveCell([], 0, { row: 2, col: 2 }, "down", false)).toEqual({
      activeRange: 0,
      active: { row: 2, col: 2 },
    });
  });
});
