import { describe, expect, it } from "vitest";
import type { XlsxSheetObject } from "../../../generated/commands";
import type { XlsxObjectPanePart } from "../canvas/objectGeometry";
import { contentTransform, primaryPart } from "./XlsxCanvasObjectLayer";
import { cropStyle, shapeBoxStyle } from "./XlsxObjectViews";

function part(
  pane: XlsxObjectPanePart["pane"],
  clip: [number, number, number, number],
  box: [number, number, number, number],
): XlsxObjectPanePart {
  return {
    pane,
    clip: { x: clip[0], y: clip[1], w: clip[2], h: clip[3] },
    box: { x: box[0], y: box[1], w: box[2], h: box[3] },
  };
}

describe("primaryPart", () => {
  it("picks the pane holding the object's top-left corner", () => {
    const left = part("left", [40, 24, 100, 300], [90, 30, 100, 20]);
    const main = part("main", [140, 24, 300, 300], [90, 30, 100, 20]);
    expect(primaryPart([main, left])?.pane).toBe("left");
  });

  it("falls back to the largest visible part when the corner is hidden", () => {
    const top = part("top", [140, 24, 300, 20], [100, 10, 200, 100]);
    const main = part("main", [140, 44, 300, 300], [100, 10, 200, 100]);
    expect(primaryPart([top, main])?.pane).toBe("main");
  });

  it("returns null for no parts", () => {
    expect(primaryPart([])).toBeNull();
  });
});

describe("contentTransform", () => {
  const base = { rotationDeg: 0, flipH: false, flipV: false } as XlsxSheetObject;
  it("is undefined without rotation or flip", () => {
    expect(contentTransform(base)).toBeUndefined();
  });
  it("combines rotation and flips", () => {
    expect(contentTransform({ ...base, rotationDeg: 30, flipH: true })).toBe(
      "rotate(30deg) scale(-1, 1)",
    );
  });
});

describe("cropStyle", () => {
  it("scales and offsets so the kept part fills the box", () => {
    const style = cropStyle({ l: 0.25, t: 0.2, r: 0.25, b: 0.3 }, 100, 50);
    expect(style).toMatchObject({ width: 200, height: 100, left: -50, top: -20 });
  });
});

describe("shapeBoxStyle", () => {
  it("maps fill, line and preset to CSS", () => {
    const style = shapeBoxStyle(
      {
        preset: "ellipse",
        fill: "#ff0000",
        line: { color: "#000000", widthPx: 2, dash: "dash" },
        text: null,
      },
      100,
      50,
    );
    expect(style).toEqual({
      background: "#ff0000",
      border: "2px dashed #000000",
      borderRadius: "50%",
    });
  });

  it("rounds roundRect corners by the short side and leaves no border without a line", () => {
    const style = shapeBoxStyle(
      { preset: "roundRect", fill: null, line: null, text: null },
      100,
      50,
    );
    expect(style).toEqual({ background: "transparent", border: undefined, borderRadius: 8 });
  });
});
