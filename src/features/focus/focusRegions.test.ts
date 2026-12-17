import { describe, expect, it } from "vitest";
import {
  MAX_FOCUS_MASKS,
  hasRegions,
  normalizeRegions,
  rectFromPoints,
  rectStyle,
  relativePoint,
} from "./focusRegions";

describe("focusRegions", () => {
  it("turns a drag in any direction into a clamped rect and drops tiny ones", () => {
    expect(rectFromPoints({ x: 0.8, y: 0.6 }, { x: 0.2, y: 0.1 })).toEqual({
      x: 0.2,
      y: 0.1,
      width: expect.closeTo(0.6, 6),
      height: expect.closeTo(0.5, 6),
    });
    expect(rectFromPoints({ x: -1, y: 0.5 }, { x: 2, y: 0.9 })).toMatchObject({
      x: 0,
      width: 1,
    });
    expect(rectFromPoints({ x: 0.5, y: 0.5 }, { x: 0.502, y: 0.9 })).toBeNull();
  });

  it("maps pointer positions into the element", () => {
    const bounds = { left: 100, top: 50, width: 200, height: 100 };
    expect(relativePoint(200, 100, bounds)).toEqual({ x: 0.5, y: 0.5 });
    expect(relativePoint(0, 500, bounds)).toEqual({ x: 0, y: 1 });
    expect(relativePoint(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toEqual({
      x: 0,
      y: 0,
    });
  });

  it("collapses empty settings and caps masks", () => {
    expect(hasRegions(null)).toBe(false);
    expect(normalizeRegions({ crop: null, masks: [] })).toBeNull();
    const mask = { x: 0, y: 0, width: 0.1, height: 0.1 };
    const many = normalizeRegions({ masks: Array(MAX_FOCUS_MASKS + 3).fill(mask) });
    expect(many?.masks).toHaveLength(MAX_FOCUS_MASKS);
    expect(many?.crop).toBeNull();
  });

  it("positions rects with percentages", () => {
    expect(rectStyle({ x: 0.25, y: 0, width: 0.5, height: 1 })).toEqual({
      left: "25%",
      top: "0%",
      width: "50%",
      height: "100%",
    });
  });
});
