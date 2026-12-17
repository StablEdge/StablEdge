import { describe, expect, it } from "vitest";
import type { XlsxObjectAnchor, XlsxSheetObject } from "../../../generated/commands";
import { EMU_PER_PX } from "../canvas/objectGeometry";
import type { XlsxPaneView, XlsxViewport } from "../canvas/viewport";
import type { XlsxSheetGeometry } from "../data/sheetLayout";
import { layerSnapshot, partOffset, wheelDeltaPx } from "./objectLayerFrame";
import { isDrawableMediaId, mediaExtension, undrawableWhatKey } from "./XlsxObjectViews";

// 列宽 100、行高 20
const geometry = {
  colLeft: (c: number) => c * 100,
  colWidth: () => 100,
  rowTop: (r: number) => r * 20,
  rowHeight: () => 20,
} as unknown as XlsxSheetGeometry;

const point = (col: number, row: number) => ({ col, colOffEmu: 0, row, rowOffEmu: 0 });

function anchor(): XlsxObjectAnchor {
  return {
    type: "twoCell",
    editAs: null,
    from: point(1, 1),
    to: point(2, 3),
    ext: { cx: 100 * EMU_PER_PX, cy: 40 * EMU_PER_PX },
    pos: null,
  };
}

function view(originX: number, zoom = 1): XlsxViewport {
  const pane: XlsxPaneView = {
    pane: "main",
    rect: { x: 40, y: 24, w: 600, h: 400 },
    originX,
    originY: 0,
    rows: { r0: 0, r1: 0 },
    cols: { c0: 0, c1: 0 },
  };
  return { zoom, panes: [pane], geometry } as unknown as XlsxViewport;
}

const objects: XlsxSheetObject[] = [
  {
    id: "d1#2",
    kind: "picture",
    name: "Picture 2",
    altText: null,
    anchor: anchor(),
    z: 0,
    hidden: false,
    rotationDeg: 0,
    flipH: false,
    flipV: false,
  },
];

describe("layerSnapshot", () => {
  it("keeps the signature when only scrolling moves objects", () => {
    const a = layerSnapshot(view(0), objects, null);
    const b = layerSnapshot(view(30), objects, null);
    expect(a.placed).toHaveLength(1);
    expect(b.signature).toBe(a.signature);
    expect(partOffset(b.placed[0]!.parts[0]!).left).toBe(
      partOffset(a.placed[0]!.parts[0]!).left - 30,
    );
  });

  it("changes the signature on zoom, mount set and selection", () => {
    const base = layerSnapshot(view(0), objects, null).signature;
    expect(layerSnapshot(view(0, 2), objects, null).signature).not.toBe(base);
    expect(layerSnapshot(view(5000), objects, null).signature).not.toBe(base);
    const selected = layerSnapshot(view(0), objects, "d1#2");
    expect(selected.signature).not.toBe(base);
    expect(selected.selected?.object.id).toBe("d1#2");
    // 选中时滚动要重渲染（选择框跟着走）
    expect(layerSnapshot(view(30), objects, "d1#2").signature).not.toBe(selected.signature);
  });
});

describe("wheelDeltaPx", () => {
  it("converts line and page deltas to pixels", () => {
    expect(wheelDeltaPx(12, 0)).toBe(12);
    expect(wheelDeltaPx(3, 1)).toBeGreaterThan(3);
    expect(wheelDeltaPx(1, 2)).toBeGreaterThan(wheelDeltaPx(1, 1));
  });
});

describe("media format helpers", () => {
  it("skips formats <img> cannot draw", () => {
    expect(mediaExtension("xl/media/image1.PNG")).toBe("png");
    expect(isDrawableMediaId("xl/media/image1.jpeg")).toBe(true);
    expect(isDrawableMediaId("xl/media/image2.emf")).toBe(false);
    expect(isDrawableMediaId("xl/media/image3.tiff")).toBe(false);
    expect(undrawableWhatKey("xl/media/image2.emf", null)).toMatch(/what\.emf$/);
    expect(undrawableWhatKey("xl/media/image3.tiff", null)).toMatch(/kind\.picture$/);
  });
});
