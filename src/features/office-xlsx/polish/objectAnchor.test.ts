import { describe, expect, it } from "vitest";
import {
  anchorToRect,
  emuToPx,
  insertImageAnchor,
  moveRect,
  pxToEmu,
  rectToAnchor,
  resizeRect,
  type XlsxAxisLike,
  type XlsxObjectAnchorLike,
} from "./objectAnchor";

const uniform = (size: number): XlsxAxisLike => ({
  start: (i) => i * size,
  size: () => size,
  indexAt: (px) => Math.floor(px / size),
});
const COLS = uniform(64);
const ROWS = uniform(20);

const twoCell: XlsxObjectAnchorLike = {
  type: "twoCell",
  editAs: "oneCell",
  from: { col: 1, colOffEmu: pxToEmu(10), row: 2, rowOffEmu: 0 },
  to: { col: 3, colOffEmu: pxToEmu(32), row: 6, rowOffEmu: pxToEmu(5) },
  ext: null,
  pos: null,
};

describe("unit conversion", () => {
  it("uses 9525 EMU per pixel", () => {
    expect(pxToEmu(1)).toBe(9525);
    expect(emuToPx(952500)).toBe(100);
  });
});

describe("anchorToRect / rectToAnchor", () => {
  it("converts a two-cell anchor to a pixel rect and back without loss", () => {
    const rect = anchorToRect(twoCell, COLS, ROWS);
    expect(rect).toEqual({ x: 74, y: 40, w: 150, h: 85 });
    expect(rectToAnchor(rect, twoCell, COLS, ROWS)).toEqual(twoCell);
  });

  it("handles one-cell and absolute anchors with their extents", () => {
    const oneCell: XlsxObjectAnchorLike = {
      type: "oneCell",
      editAs: null,
      from: { col: 0, colOffEmu: 0, row: 1, rowOffEmu: pxToEmu(4) },
      to: null,
      ext: { cx: pxToEmu(50), cy: pxToEmu(30) },
      pos: null,
    };
    expect(anchorToRect(oneCell, COLS, ROWS)).toEqual({ x: 0, y: 24, w: 50, h: 30 });
    const absolute: XlsxObjectAnchorLike = {
      type: "absolute",
      editAs: null,
      from: null,
      to: null,
      ext: { cx: pxToEmu(8), cy: pxToEmu(9) },
      pos: { x: pxToEmu(100), y: pxToEmu(7) },
    };
    const rect = anchorToRect(absolute, COLS, ROWS);
    expect(rect).toEqual({ x: 100, y: 7, w: 8, h: 9 });
    expect(rectToAnchor(rect, absolute, COLS, ROWS)).toEqual(absolute);
  });

  it("clamps offsets larger than the cell (hidden or shrunk columns)", () => {
    const hidden: XlsxAxisLike = {
      start: (i) => (i <= 1 ? 0 : (i - 1) * 64),
      size: (i) => (i === 1 ? 0 : 64),
      indexAt: COLS.indexAt,
    };
    const anchor = { ...twoCell, from: { col: 1, colOffEmu: pxToEmu(30), row: 0, rowOffEmu: 0 } };
    expect(anchorToRect(anchor, hidden, ROWS).x).toBe(0);
  });
});

describe("moveRect / resizeRect", () => {
  const rect = { x: 100, y: 50, w: 200, h: 100 };

  it("moves without leaving the sheet's top-left corner", () => {
    expect(moveRect(rect, 10, -5)).toEqual({ x: 110, y: 45, w: 200, h: 100 });
    expect(moveRect(rect, -500, -500)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
  });

  it("resizes from edges and corners, keeping the opposite side fixed", () => {
    expect(resizeRect(rect, "e", 40, 99, false)).toEqual({ x: 100, y: 50, w: 240, h: 100 });
    expect(resizeRect(rect, "nw", 20, 10, false)).toEqual({ x: 120, y: 60, w: 180, h: 90 });
    expect(resizeRect(rect, "s", 0, -200, false)).toEqual({ x: 100, y: 50, w: 200, h: 4 });
  });

  it("keeps the aspect ratio on corner handles when asked", () => {
    expect(resizeRect(rect, "se", 100, 10, true)).toEqual({ x: 100, y: 50, w: 300, h: 150 });
    expect(resizeRect(rect, "e", 100, 0, true)).toEqual({ x: 100, y: 50, w: 300, h: 100 });
  });

  it("does not grow past the top-left corner when dragging north-west", () => {
    expect(resizeRect(rect, "nw", -500, -500, false)).toEqual({ x: 0, y: 0, w: 300, h: 150 });
  });
});

describe("insertImageAnchor", () => {
  it("places the image at the active cell as twoCell + editAs oneCell", () => {
    const anchor = insertImageAnchor(
      { row: 1, col: 2 },
      { w: 100, h: 40 },
      { w: 1000, h: 800 },
      COLS,
      ROWS,
    );
    expect(anchor.type).toBe("twoCell");
    expect(anchor.editAs).toBe("oneCell");
    expect(anchorToRect(anchor, COLS, ROWS)).toEqual({ x: 128, y: 20, w: 100, h: 40 });
  });

  it("scales large images down to fit, keeping the aspect ratio", () => {
    const anchor = insertImageAnchor(
      { row: 0, col: 0 },
      { w: 2000, h: 1000 },
      { w: 500, h: 500 },
      COLS,
      ROWS,
    );
    expect(anchorToRect(anchor, COLS, ROWS)).toEqual({ x: 0, y: 0, w: 500, h: 250 });
  });
});
