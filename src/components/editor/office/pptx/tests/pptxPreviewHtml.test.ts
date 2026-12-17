import { describe, expect, it } from "vitest";
import { renderSlidePreviewHtml } from "../render/pptxPreviewHtml";
import {
  DEFAULT_SLIDE_HEIGHT_EMU,
  DEFAULT_SLIDE_WIDTH_EMU,
  PPTX_ALIGN,
  PPTX_ANCHOR,
} from "../constants";
import type { PptxModel, PptxParagraph, PptxTextShape } from "../model/pptxModel";

function paragraph(id: string, text: string): PptxParagraph {
  return {
    id,
    align: PPTX_ALIGN.LEFT,
    bullet: false,
    bulletColorHex: null,
    metrics: {
      marginLeftEmu: null,
      indentEmu: null,
      spaceBeforePct: null,
      spaceBeforePt: null,
      spaceAfterPct: null,
      spaceAfterPt: null,
      lineSpacingPct: null,
      lineSpacingPt: null,
    },
    runs: [
      {
        id: `${id}-r0`,
        text,
        style: {
          fontFamily: "Calibri",
          fontSizeHpt: 1800,
          bold: false,
          italic: false,
          underline: false,
          colorHex: "#222222",
          shadow: null,
        },
      },
    ],
  };
}

function textShape(shapeId: string, text: string): PptxTextShape {
  return {
    shapeId,
    name: `name-${shapeId}`,
    xEmu: 0,
    yEmu: 0,
    cxEmu: 3000000,
    cyEmu: 1000000,
    anchor: PPTX_ANCHOR.TOP,
    fillHex: null,
    fillColor: null,
    gradient: null,
    line: null,
    geometry: null,
    transform: { rotationDeg: 0, flipH: false, flipV: false },
    shadow: null,
    effects: null,
    groupKey: null,
    groupEffects: null,
    textInsets: { leftEmu: 0, rightEmu: 0, topEmu: 0, bottomEmu: 0 },
    wrap: "square",
    autofit: null,
    paragraphs: [paragraph(`${shapeId}-p0`, text)],
  };
}

function model(shapes: PptxTextShape[]): PptxModel {
  return {
    slideWidthEmu: DEFAULT_SLIDE_WIDTH_EMU,
    slideHeightEmu: DEFAULT_SLIDE_HEIGHT_EMU,
    slides: [
      {
        index: 0,
        partName: "ppt/slides/slide1.xml",
        graphics: [],
        shapes,
        images: [],
        tables: [],
        charts: [],
        background: null,
      },
    ],
    theme: { colors: { dk1: "#000000", lt1: "#ffffff" }, majorLatin: null, minorLatin: null },
  };
}

describe("renderSlidePreviewHtml", () => {
  it("derives height from the real slide ratio at the given width", () => {
    const preview = renderSlidePreviewHtml(model([textShape("1", "hello")]), 0, 144);
    expect(preview).not.toBeNull();
    expect(preview?.widthPx).toBe(144);
    expect(preview?.heightPx).toBeCloseTo(
      (144 * DEFAULT_SLIDE_HEIGHT_EMU) / DEFAULT_SLIDE_WIDTH_EMU,
    );
  });

  it("emits run text and run color inside the fragment", () => {
    const preview = renderSlidePreviewHtml(model([textShape("1", "hello")]), 0, 144);
    expect(preview?.html).toContain("hello");
    expect(preview?.html).toContain("color:#222222");
  });

  it("escapes html-significant characters in run text", () => {
    const preview = renderSlidePreviewHtml(model([textShape("1", "a < b & c")]), 0, 144);
    expect(preview?.html).toContain("a &lt; b &amp; c");
    expect(preview?.html).not.toContain("a < b & c");
  });

  it("returns null for an out-of-range slide index", () => {
    expect(renderSlidePreviewHtml(model([textShape("1", "x")]), 5, 144)).toBeNull();
  });

  it("renders text shape background through svg while keeping text html", () => {
    const shape = {
      ...textShape("1", "inside"),
      fillHex: "#ff0000",
      fillColor: { hex: "#ff0000", alpha: 0.5 },
      geometry: { preset: "ellipse", adjustments: {} },
    };
    const preview = renderSlidePreviewHtml(model([shape]), 0, 144);
    expect(preview?.html).toContain("<svg");
    expect(preview?.html).toContain("<path");
    expect(preview?.html).toContain('fill="#ff0000"');
    expect(preview?.html).toContain('fill-opacity="0.5"');
    expect(preview?.html).toContain("inside");
  });
});
