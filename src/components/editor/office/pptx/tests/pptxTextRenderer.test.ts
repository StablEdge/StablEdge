import { describe, expect, it } from "vitest";
import { renderParagraph } from "../render/pptxTextRenderer";
import { EMPTY_PARAGRAPH_METRICS } from "../model/pptxOoxmlStyle";
import { PARAGRAPH_DEFAULT_LINE_HEIGHT, PPTX_ALIGN } from "../constants";
import type { PptxParagraph } from "../model/pptxModel";

function paragraph(over: Partial<PptxParagraph> = {}): PptxParagraph {
  return {
    id: "p0",
    align: PPTX_ALIGN.LEFT,
    bullet: false,
    bulletColorHex: null,
    metrics: { ...EMPTY_PARAGRAPH_METRICS },
    runs: [
      {
        id: "p0-r0",
        text: "hello",
        style: {
          fontFamily: null,
          fontSizeHpt: 1800,
          bold: false,
          italic: false,
          underline: false,
          colorHex: null,
          shadow: null,
        },
      },
    ],
    ...over,
  };
}

const BASE = { scale: 1, defaultColor: "#000000", isFirst: true };

describe("renderParagraph line spacing and autofit", () => {
  it("maps lnSpc percent against single line height ~1.2 (P3)", () => {
    const p = paragraph({ metrics: { ...EMPTY_PARAGRAPH_METRICS, lineSpacingPct: 150 } });
    const rendered = renderParagraph(p, BASE);
    expect(rendered.textStyle.lineHeight).toBeCloseTo(1.5 * PARAGRAPH_DEFAULT_LINE_HEIGHT, 6);
  });

  it("reduces line height by normAutofit lnSpcReduction (P4)", () => {
    const p = paragraph({ metrics: { ...EMPTY_PARAGRAPH_METRICS, lineSpacingPct: 100 } });
    const rendered = renderParagraph(p, { ...BASE, lineSpaceReduction: 0.2 });
    expect(rendered.textStyle.lineHeight).toBeCloseTo(1 * PARAGRAPH_DEFAULT_LINE_HEIGHT * 0.8, 6);
  });

  it("scales font size by normAutofit fontScale (P4)", () => {
    const full = renderParagraph(paragraph(), { ...BASE, fontScale: 1 });
    const half = renderParagraph(paragraph(), { ...BASE, fontScale: 0.5 });
    expect(Number(half.runs[0].style.fontSize)).toBeCloseTo(
      Number(full.runs[0].style.fontSize) / 2,
      6,
    );
  });

  it("keeps paragraph textStyle fontSize proportional to scale (P4)", () => {
    const one = renderParagraph(paragraph(), { ...BASE, scale: 1 });
    const half = renderParagraph(paragraph(), { ...BASE, scale: 0.5 });
    expect(Number(one.textStyle.fontSize)).toBeGreaterThan(0);
    expect(Number(half.textStyle.fontSize)).toBeCloseTo(Number(one.textStyle.fontSize) / 2, 6);
  });

  it("uses pre for wrap=none and pre-wrap for wrap=square (P4)", () => {
    expect(renderParagraph(paragraph(), { ...BASE, wrap: "none" }).runs[0].style.whiteSpace).toBe(
      "pre",
    );
    expect(renderParagraph(paragraph(), { ...BASE, wrap: "square" }).runs[0].style.whiteSpace).toBe(
      "pre-wrap",
    );
  });
});
