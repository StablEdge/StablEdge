import { describe, expect, it } from "vitest";

import type { XlsxObjectAnchor, XlsxSheetObject } from "../../../generated/commands";
import { childRect, expandObject, flattenLeaves, groupSvgTransform } from "./groupTransform";
import { XLSX_EMU_PER_PX } from "./objectAnchor";

const px = (n: number) => n * XLSX_EMU_PER_PX;

function absolute(x: number, y: number, w: number, h: number): XlsxObjectAnchor {
  return {
    type: "absolute",
    editAs: null,
    from: null,
    to: null,
    ext: { cx: px(w), cy: px(h) },
    pos: { x: px(x), y: px(y) },
  };
}

function obj(partial: Partial<XlsxSheetObject> & Pick<XlsxSheetObject, "id">): XlsxSheetObject {
  return {
    kind: "shape",
    name: partial.id,
    altText: null,
    anchor: absolute(0, 0, 10, 10),
    z: 0,
    hidden: false,
    rotationDeg: 0,
    flipH: false,
    flipV: false,
    ...partial,
  };
}

describe("childRect", () => {
  it("maps child coordinates into the outer rect with independent x / y scale", () => {
    const group = { chOff: { x: px(100), y: px(50) }, chExt: { cx: px(200), cy: px(100) } };
    const rect = childRect({ anchor: absolute(150, 75, 50, 25) }, group, {
      x: 10,
      y: 20,
      w: 400,
      h: 50,
    });
    expect(rect).toEqual({ x: 10 + 50 * 2, y: 20 + 25 * 0.5, w: 100, h: 12.5 });
  });

  it("falls back to 1:1 when chExt is zero", () => {
    const group = { chOff: { x: 0, y: 0 }, chExt: { cx: 0, cy: 0 } };
    expect(
      childRect({ anchor: absolute(3, 4, 5, 6) }, group, { x: 100, y: 100, w: 1, h: 1 }),
    ).toEqual({
      x: 103,
      y: 104,
      w: 5,
      h: 6,
    });
  });
});

describe("expandObject", () => {
  const inner = obj({
    id: "d#4",
    kind: "group",
    anchor: absolute(0, 0, 100, 100),
    group: { chOff: { x: 0, y: 0 }, chExt: { cx: px(10), cy: px(10) } },
    children: [obj({ id: "d#5", anchor: absolute(5, 5, 5, 5) })],
    z: 2,
  });
  const top = obj({
    id: "d#2",
    kind: "group",
    group: { chOff: { x: 0, y: 0 }, chExt: { cx: px(200), cy: px(200) } },
    children: [
      obj({ id: "d#3", anchor: absolute(0, 0, 100, 50), z: 1 }),
      obj({ id: "d#6", hidden: true }),
      inner,
    ],
  });

  it("expands nested groups, skips hidden children and keeps z order", () => {
    const node = expandObject(top, { x: 0, y: 0, w: 400, h: 400 });
    expect(node.children.map((c) => c.object.id)).toEqual(["d#3", "d#4"]);
    expect(node.children[0].rect).toEqual({ x: 0, y: 0, w: 200, h: 100 });
    expect(node.children[1].rect).toEqual({ x: 0, y: 0, w: 200, h: 200 });
    expect(node.children[1].children[0].rect).toEqual({ x: 100, y: 100, w: 100, h: 100 });
    expect(flattenLeaves(node).map((n) => n.object.id)).toEqual(["d#3", "d#5"]);
  });

  it("leaves non-group objects as a single leaf", () => {
    const shape = obj({ id: "d#9" });
    const node = expandObject(shape, { x: 1, y: 2, w: 3, h: 4 });
    expect(node.children).toEqual([]);
    expect(flattenLeaves(node)).toEqual([node]);
  });
});

describe("groupSvgTransform", () => {
  const rect = { x: 0, y: 0, w: 100, h: 50 };
  it("is empty without rotation or flip", () => {
    expect(groupSvgTransform(rect, { rotationDeg: 360, flipH: false, flipV: false })).toBe("");
  });

  it("rotates and flips around the center", () => {
    expect(groupSvgTransform(rect, { rotationDeg: 90, flipH: true, flipV: false })).toBe(
      "translate(50 25) rotate(90) scale(-1 1) translate(-50 -25)",
    );
  });
});
