import { PPTX_ALIGN, type PptxAlign } from "../constants";
import type { PptxParagraph, PptxRun, PptxTextShape } from "./pptxModel";

export interface PptxShapeStyle {
  fontFamily: string | null;
  fontSizeHpt: number | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  colorHex: string | null;
  align: PptxAlign;
}

export function paragraphFullText(p: PptxParagraph): string {
  return p.runs.map((r) => r.text).join("");
}

export function shapeFullText(shape: PptxTextShape): string {
  return shape.paragraphs.map(paragraphFullText).join("\n");
}

export function paragraphEffectiveStyle(firstPara: PptxParagraph): PptxShapeStyle {
  const firstRun = firstPara?.runs[0];
  return {
    fontFamily: firstRun?.style.fontFamily ?? null,
    fontSizeHpt: firstRun?.style.fontSizeHpt ?? null,
    bold: firstRun?.style.bold ?? false,
    italic: firstRun?.style.italic ?? false,
    underline: firstRun?.style.underline ?? false,
    colorHex: firstRun?.style.colorHex ?? null,
    align: firstPara?.align ?? PPTX_ALIGN.LEFT,
  };
}

export function runEffectiveStyle(align: PptxAlign, run: PptxRun): PptxShapeStyle {
  return {
    fontFamily: run.style.fontFamily,
    fontSizeHpt: run.style.fontSizeHpt,
    bold: run.style.bold,
    italic: run.style.italic,
    underline: run.style.underline,
    colorHex: run.style.colorHex,
    align,
  };
}

export function shapeEffectiveStyle(shape: PptxTextShape): PptxShapeStyle {
  const firstPara = shape.paragraphs[0];
  return firstPara
    ? paragraphEffectiveStyle(firstPara)
    : {
        fontFamily: null,
        fontSizeHpt: null,
        bold: false,
        italic: false,
        underline: false,
        colorHex: null,
        align: PPTX_ALIGN.LEFT,
      };
}
