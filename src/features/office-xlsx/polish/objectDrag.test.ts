import { describe, expect, it } from "vitest";

import type { XlsxSheetObject } from "../../../generated/commands";
import { anchorFor, dragFrame, locksAspect, nudgeRect, pastThreshold } from "./objectDrag";
import type { XlsxGridAxes } from "./gridBridge";
import type { XlsxAxisLike } from "./objectAnchor";

const uniform = (size: number): XlsxAxisLike => ({
  start: (i) => i * size,
  size: () => size,
  indexAt: (px) => Math.floor(px / size),
});
const axes: XlsxGridAxes = { cols: uniform(64), rows: uniform(20) };

const start = {
  gesture: "move" as const,
  screen: { x: 100, y: 50, w: 128, h: 40 },
  logical: { x: 64, y: 20, w: 64, h: 20 },
  zoom: 2,
  lockAspect: true,
};

describe("dragFrame", () => {
  it("moves in logical px and maps the preview back to the screen", () => {
    expect(dragFrame(start, 20, -10, false)).toEqual({
      logical: { x: 74, y: 15, w: 64, h: 20 },
      screen: { x: 120, y: 40, w: 128, h: 40 },
    });
  });

  it("clamps at the sheet's top-left corner", () => {
    expect(dragFrame(start, -1000, -1000, false).logical).toEqual({ x: 0, y: 0, w: 64, h: 20 });
  });

  it("keeps the aspect ratio on corner handles unless Shift flips it", () => {
    const corner = { ...start, gesture: "se" as const };
    expect(dragFrame(corner, 128, 0, false).logical).toEqual({ x: 64, y: 20, w: 128, h: 40 });
    expect(dragFrame(corner, 128, 0, true).logical).toEqual({ x: 64, y: 20, w: 128, h: 20 });
  });
});

describe("threshold, nudge and lock", () => {
  it("treats tiny moves as a click", () => {
    expect(pastThreshold(2, -2)).toBe(false);
    expect(pastThreshold(0, 3)).toBe(true);
  });

  it("nudges by one logical px and stops at the edge", () => {
    expect(nudgeRect({ x: 5, y: 5, w: 10, h: 10 }, "ArrowRight")).toEqual({
      x: 6,
      y: 5,
      w: 10,
      h: 10,
    });
    expect(nudgeRect({ x: 0, y: 5, w: 10, h: 10 }, "ArrowLeft")).toBeNull();
    expect(nudgeRect({ x: 5, y: 5, w: 10, h: 10 }, "a")).toBeNull();
  });

  it("locks only pictures", () => {
    expect(locksAspect({ kind: "picture" } as XlsxSheetObject)).toBe(true);
    expect(locksAspect({ kind: "group" } as XlsxSheetObject)).toBe(false);
  });
});

describe("anchorFor", () => {
  it("keeps the anchor type and lands twoCell corners on cells", () => {
    const object = {
      anchor: { type: "twoCell", editAs: "oneCell", from: null, to: null, ext: null, pos: null },
    } as unknown as XlsxSheetObject;
    const anchor = anchorFor(object, { x: 64, y: 30, w: 96, h: 20 }, axes);
    expect(anchor.type).toBe("twoCell");
    expect(anchor.editAs).toBe("oneCell");
    expect(anchor.from).toMatchObject({ col: 1, row: 1 });
    expect(anchor.to).toMatchObject({ col: 2, row: 2 });
  });
});
