/** 测试夹具：最小可渲染的文本框、幻灯片、演示文稿。 */
import {
  DEFAULT_SLIDE_HEIGHT_EMU,
  DEFAULT_SLIDE_WIDTH_EMU,
  PPTX_ALIGN,
  PPTX_ANCHOR,
} from "../constants";
import type { PptxModel, PptxSlide, PptxTextShape } from "../model/pptxModel";

export interface EmuBox {
  xEmu: number;
  yEmu: number;
  cxEmu: number;
  cyEmu: number;
}

/** 一个只有一段、一个 run 的文本框；run 的文字就是 `text`。 */
export function textShapeFixture(shapeId: string, box: EmuBox, text = shapeId): PptxTextShape {
  return {
    shapeId,
    name: shapeId,
    ...box,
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
    paragraphs: [
      {
        id: `${shapeId}-p0`,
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
            id: `${shapeId}-p0-r0`,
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
      },
    ],
  };
}

export function slideFixture(index: number, shapes: PptxTextShape[]): PptxSlide {
  return {
    index,
    partName: `ppt/slides/slide${index + 1}.xml`,
    graphics: [],
    shapes,
    images: [],
    tables: [],
    charts: [],
    background: null,
  };
}

export function deckFixture(slides: PptxSlide[]): PptxModel {
  return {
    slideWidthEmu: DEFAULT_SLIDE_WIDTH_EMU,
    slideHeightEmu: DEFAULT_SLIDE_HEIGHT_EMU,
    slides,
    theme: { colors: { dk1: "#000000", lt1: "#ffffff" }, majorLatin: null, minorLatin: null },
  };
}
