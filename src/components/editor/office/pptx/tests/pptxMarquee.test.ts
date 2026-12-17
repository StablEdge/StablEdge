import { describe, expect, it } from "vitest";
import {
  boxBetween,
  boxContains,
  isTextCoveredAt,
  mergeObjects,
  objectRefs,
  objectsInside,
  topObjectAt,
} from "../editing/pptxMarquee";
import type { PptxGraphicShape } from "../model/pptxGraphicShapes";
import type { PptxImageShape } from "../model/pptxMedia";
import type { PptxTextShape } from "../model/pptxModel";
import type { PptxRenderItem, ShapeBox } from "../render/pptxShapeTreeRenderer";

function box(leftPx: number, topPx: number, widthPx: number, heightPx: number): ShapeBox {
  return { leftPx, topPx, widthPx, heightPx };
}

// 几何与命中只读 key、kind、id 和布局盒，夹具里其余字段省略。
const BACKDROP: PptxRenderItem = {
  kind: "image",
  key: "i-bg",
  image: { imageId: "bg" } as PptxImageShape,
  box: box(0, 0, 960, 540),
};
const LINE: PptxRenderItem = {
  kind: "graphic",
  key: "g-line",
  shape: { shapeId: "line" } as PptxGraphicShape,
  box: box(100, 300, 200, 0),
};
const TITLE: PptxRenderItem = {
  kind: "text",
  key: "t-title",
  shape: { shapeId: "title" } as PptxTextShape,
  box: box(100, 100, 300, 80),
};
const NOTE: PptxRenderItem = {
  kind: "text",
  key: "t-note",
  shape: { shapeId: "note" } as PptxTextShape,
  box: box(500, 100, 200, 80),
};
const ITEMS = [BACKDROP, LINE, TITLE, NOTE];

function keys(objects: { key: string }[]): string[] {
  return objects.map((object) => object.key);
}

describe("boxBetween", () => {
  it("normalises a drag in any direction to a box with non-negative size", () => {
    expect(boxBetween({ x: 300, y: 200 }, { x: 100, y: 50 })).toEqual(box(100, 50, 200, 150));
    expect(boxBetween({ x: 100, y: 50 }, { x: 300, y: 200 })).toEqual(box(100, 50, 200, 150));
  });
});

describe("boxContains", () => {
  it("is true only when the inner box lies fully inside", () => {
    expect(boxContains(box(0, 0, 100, 100), box(10, 10, 50, 50))).toBe(true);
    expect(boxContains(box(0, 0, 100, 100), box(60, 60, 50, 50))).toBe(false);
  });

  it("tolerates sub-pixel overshoot from fractional layout", () => {
    expect(boxContains(box(0, 0, 100, 100), box(-0.4, 0, 100.4, 100))).toBe(true);
    expect(boxContains(box(0, 0, 100, 100), box(-2, 0, 100, 100))).toBe(false);
  });
});

describe("objectRefs", () => {
  it("maps every render item to its key, type and id", () => {
    expect(objectRefs(ITEMS)).toEqual([
      { key: "i-bg", type: "image", shapeId: "bg" },
      { key: "g-line", type: "graphic", shapeId: "line" },
      { key: "t-title", type: "text", shapeId: "title" },
      { key: "t-note", type: "text", shapeId: "note" },
    ]);
  });
});

describe("objectsInside", () => {
  it("takes fully enclosed objects and skips ones that are only touched", () => {
    // 框住标题和线；便签只被碰到一半；铺满整页的底图没被框住。
    expect(keys(objectsInside(ITEMS, box(50, 50, 550, 300)))).toEqual(["g-line", "t-title"]);
  });

  it("takes everything when the box covers the whole slide", () => {
    expect(keys(objectsInside(ITEMS, box(-10, -10, 1000, 600)))).toEqual(keys(ITEMS));
  });
});

describe("topObjectAt", () => {
  it("returns the topmost object under the point", () => {
    expect(topObjectAt(ITEMS, { x: 150, y: 120 })?.key).toBe("t-title");
    expect(topObjectAt(ITEMS, { x: 800, y: 400 })?.key).toBe("i-bg");
  });

  it("hits a zero-height line within the slop distance", () => {
    expect(topObjectAt(ITEMS, { x: 200, y: 302 })?.key).toBe("g-line");
    expect(topObjectAt(ITEMS, { x: 200, y: 310 })?.key).toBe("i-bg");
  });

  it("returns null on empty canvas", () => {
    expect(topObjectAt([TITLE, NOTE], { x: 450, y: 400 })).toBeNull();
  });
});

describe("isTextCoveredAt", () => {
  const upright = { rotationDeg: 0, flipH: false, flipV: false };
  const BODY: PptxRenderItem = {
    kind: "text",
    key: "t-body",
    shape: { shapeId: "body", transform: upright } as PptxTextShape,
    box: box(50, 120, 400, 40),
  };
  const PHOTO: PptxRenderItem = {
    kind: "image",
    key: "i-photo",
    image: { imageId: "photo", transform: upright } as PptxImageShape,
    box: box(100, 100, 200, 100),
  };

  function block(fill: Partial<PptxGraphicShape>, rotationDeg = 0): PptxRenderItem {
    const shape = {
      shapeId: "block",
      fillColor: null,
      fillHex: null,
      gradient: null,
      ...fill,
      transform: { ...upright, rotationDeg },
    } as PptxGraphicShape;
    return { kind: "graphic", key: "g-block", shape, box: box(100, 100, 200, 20) };
  }
  const SOLID = { fillColor: { hex: "#2f6fdb", alpha: 1 } };

  it("is true where a picture above hides the text, false beside the picture", () => {
    expect(isTextCoveredAt([BODY, PHOTO], { x: 150, y: 130 })).toBe(true);
    expect(isTextCoveredAt([BODY, PHOTO], { x: 60, y: 130 })).toBe(false);
  });

  it("is false when the text is above the picture", () => {
    expect(isTextCoveredAt([PHOTO, BODY], { x: 150, y: 130 })).toBe(false);
  });

  it("counts a filled shape but not an outline-only or fully transparent one", () => {
    const point = { x: 150, y: 110 };
    const words: PptxRenderItem = { ...BODY, box: box(50, 90, 400, 40) };
    expect(isTextCoveredAt([words, block(SOLID)], point)).toBe(true);
    expect(isTextCoveredAt([words, block({})], point)).toBe(false);
    expect(
      isTextCoveredAt([words, block({ fillColor: { hex: "#2f6fdb", alpha: 0 } })], point),
    ).toBe(false);
  });

  it("uses the rotated rectangle of the covering shape", () => {
    const page: PptxRenderItem = { ...BODY, box: box(0, 0, 960, 540) };
    // 200×20 的横条转 90° 后竖过来：占 x 190–210、y 10–210。
    const bar = block(SOLID, 90);
    expect(isTextCoveredAt([page, bar], { x: 200, y: 50 })).toBe(true);
    expect(isTextCoveredAt([page, bar], { x: 120, y: 110 })).toBe(false);
  });
});

describe("mergeObjects", () => {
  it("appends new objects and keeps existing ones once", () => {
    const [backdrop, line, title] = objectRefs(ITEMS);
    expect(keys(mergeObjects([title, backdrop], [backdrop, line]))).toEqual([
      "t-title",
      "i-bg",
      "g-line",
    ]);
  });
});
