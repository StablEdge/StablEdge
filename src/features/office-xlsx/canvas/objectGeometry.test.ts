import { describe, expect, it } from "vitest";
import type { XlsxObjectAnchor, XlsxSheetObject } from "../../../generated/commands";
import type { XlsxSheetGeometry } from "../data/sheetLayout";
import type { XlsxPaneView, XlsxViewport } from "./viewport";
import { anchorRect, EMU_PER_PX, objectPaneParts, placeObjects } from "./objectGeometry";

// 列宽 100、行高 20，第 2 列隐藏（宽 0）
const geometry = {
  colLeft: (c: number) => c * 100 - (c > 2 ? 100 : 0),
  colWidth: (c: number) => (c === 2 ? 0 : 100),
  rowTop: (r: number) => r * 20,
  rowHeight: () => 20,
} as unknown as XlsxSheetGeometry;

const point = (col: number, colPx: number, row: number, rowPx: number) => ({
  col,
  colOffEmu: colPx * EMU_PER_PX,
  row,
  rowOffEmu: rowPx * EMU_PER_PX,
});

function anchor(partial: Partial<XlsxObjectAnchor>): XlsxObjectAnchor {
  return { type: "twoCell", editAs: null, from: null, to: null, ext: null, pos: null, ...partial };
}

function pane(
  name: XlsxPaneView["pane"],
  x: number,
  y: number,
  w: number,
  h: number,
  ox: number,
  oy: number,
): XlsxPaneView {
  return {
    pane: name,
    rect: { x, y, w, h },
    originX: ox,
    originY: oy,
    rows: { r0: 0, r1: 0 },
    cols: { c0: 0, c1: 0 },
  };
}

function view(panes: XlsxPaneView[], zoom = 1): XlsxViewport {
  return { zoom, panes, geometry } as unknown as XlsxViewport;
}

function object(id: string, z: number, a: XlsxObjectAnchor, hidden = false): XlsxSheetObject {
  return {
    id,
    kind: "picture",
    name: id,
    altText: null,
    anchor: a,
    z,
    hidden,
    rotationDeg: 0,
    flipH: false,
    flipV: false,
  };
}

describe("anchorRect", () => {
  it("twoCell uses from/to with offsets", () => {
    const rect = anchorRect(geometry, anchor({ from: point(0, 10, 1, 5), to: point(1, 50, 3, 0) }));
    expect(rect).toEqual({ x: 10, y: 25, w: 140, h: 35 });
  });

  it("clamps offsets into the cell and treats hidden columns as zero width", () => {
    const rect = anchorRect(
      geometry,
      anchor({ from: point(0, 500, 0, 0), to: point(2, 40, 1, 0) }),
    );
    expect(rect).toEqual({ x: 100, y: 0, w: 100, h: 20 });
  });

  it("oneCell uses from + ext, absolute uses pos + ext", () => {
    const ext = { cx: 200 * EMU_PER_PX, cy: 50 * EMU_PER_PX };
    expect(anchorRect(geometry, anchor({ type: "oneCell", from: point(1, 0, 2, 0), ext }))).toEqual(
      { x: 100, y: 40, w: 200, h: 50 },
    );
    expect(
      anchorRect(
        geometry,
        anchor({ type: "absolute", pos: { x: 30 * EMU_PER_PX, y: 60 * EMU_PER_PX }, ext }),
      ),
    ).toEqual({ x: 30, y: 60, w: 200, h: 50 });
  });

  it("returns null when the anchor is incomplete", () => {
    expect(anchorRect(geometry, anchor({ from: point(0, 0, 0, 0) }))).toBeNull();
    expect(anchorRect(geometry, anchor({ type: "oneCell", from: point(0, 0, 0, 0) }))).toBeNull();
    expect(anchorRect(geometry, anchor({ type: "absolute", ext: { cx: 1, cy: 1 } }))).toBeNull();
  });
});

describe("objectPaneParts", () => {
  it("maps with scroll and zoom into the main pane", () => {
    const parts = objectPaneParts(view([pane("main", 40, 24, 400, 300, 100, 20)], 2), {
      x: 150,
      y: 30,
      w: 50,
      h: 10,
    });
    expect(parts).toEqual([
      {
        pane: "main",
        clip: { x: 40, y: 24, w: 400, h: 300 },
        box: { x: 140, y: 44, w: 100, h: 20 },
      },
    ]);
  });

  it("splits an object across the freeze line into both panes", () => {
    // 冻结 1 列（宽 100），滚动段从逻辑 x = 100 开始
    const panes = [pane("left", 40, 24, 100, 300, 0, 0), pane("main", 140, 24, 300, 300, 100, 0)];
    const parts = objectPaneParts(view(panes), { x: 50, y: 0, w: 100, h: 20 });
    expect(parts.map((p) => [p.pane, p.box.x])).toEqual([
      ["left", 90],
      ["main", 90],
    ]);
  });

  it("drops panes the object doesn't reach", () => {
    expect(
      objectPaneParts(view([pane("main", 40, 24, 100, 100, 0, 0)]), { x: 500, y: 0, w: 10, h: 10 }),
    ).toEqual([]);
  });
});

describe("placeObjects", () => {
  it("skips hidden or unanchored objects and orders by z", () => {
    const v = view([pane("main", 0, 0, 1000, 1000, 0, 0)]);
    const a = anchor({ from: point(0, 0, 0, 0), to: point(1, 0, 1, 0) });
    const placed = placeObjects(v, [
      object("b", 2, a),
      object("a", 1, a),
      object("h", 0, a, true),
      object("x", 3, anchor({})),
    ]);
    expect(placed.map((p) => p.object.id)).toEqual(["a", "b"]);
  });
});
