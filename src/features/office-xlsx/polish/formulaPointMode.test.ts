import { describe, expect, it } from "vitest";
import {
  XLSX_POINT_MODE_IDLE,
  applyPointRef,
  canStartPointMode,
  endPointMode,
  isInsideString,
  isPointModeActive,
} from "./formulaPointMode";

const G5 = { r0: 4, c0: 6, r1: 4, c1: 6 };
const H7 = { r0: 6, c0: 7, r1: 6, c1: 7 };
const E3_E8 = { r0: 2, c0: 4, r1: 7, c1: 4 };

describe("canStartPointMode", () => {
  it("starts after operators, brackets and separators", () => {
    expect(canStartPointMode("=", 1)).toBe(true);
    expect(canStartPointMode("=SUM(", 5)).toBe(true);
    expect(canStartPointMode("=A1+ ", 5)).toBe(true);
    expect(canStartPointMode("=SUM(A1:", 8)).toBe(true);
    expect(canStartPointMode("=IF(A1,", 7)).toBe(true);
  });

  it("does not start after a value, outside formulas or inside strings", () => {
    expect(canStartPointMode("=A1", 3)).toBe(false);
    expect(canStartPointMode("=SUM(A1)", 8)).toBe(false);
    expect(canStartPointMode("A+", 2)).toBe(false);
    expect(canStartPointMode('="x,', 4)).toBe(false);
    expect(canStartPointMode('="a""b"&', 8)).toBe(true);
  });

  it("detects string literals with doubled quotes", () => {
    expect(isInsideString('="a""b', 6)).toBe(true);
    expect(isInsideString('="a""b"', 7)).toBe(false);
  });
});

describe("applyPointRef", () => {
  it("inserts a reference at the caret and remembers it as pending", () => {
    const out = applyPointRef("=SUM(E3:E8)*F12+", 16, XLSX_POINT_MODE_IDLE, G5, null);
    expect(out).toEqual({
      text: "=SUM(E3:E8)*F12+G5",
      caret: 18,
      state: { pending: { start: 16, end: 18 } },
    });
  });

  it("replaces the pending reference on the next click or arrow key", () => {
    const first = applyPointRef("=+1", 2, XLSX_POINT_MODE_IDLE, G5, null);
    expect(first?.text).toBe("=+G51");
    const second = first && applyPointRef(first.text, first.caret, first.state, E3_E8, null);
    expect(second).toEqual({
      text: "=+E3:E81",
      caret: 7,
      state: { pending: { start: 2, end: 7 } },
    });
    expect(second && isPointModeActive(second.text, second.caret, second.state)).toBe(true);
  });

  it("adds a sheet prefix for references to other sheets", () => {
    const out = applyPointRef("=", 1, XLSX_POINT_MODE_IDLE, H7, "My Sheet");
    expect(out?.text).toBe("='My Sheet'!H7");
  });

  it("returns null when the caret does not allow pointing", () => {
    expect(applyPointRef("=A1", 3, XLSX_POINT_MODE_IDLE, G5, null)).toBeNull();
  });

  it("does not replace a stale pending span after the caret moved", () => {
    const first = applyPointRef("=SUM(", 5, XLSX_POINT_MODE_IDLE, G5, null);
    expect(first).not.toBeNull();
    if (!first) return;
    const typed = `${first.text})`;
    expect(applyPointRef(typed, typed.length, first.state, H7, null)).toBeNull();
    expect(endPointMode()).toEqual({ pending: null });
  });
});
