import { describe, expect, it } from "vitest";
import { objectsReferenceText, slideReferenceText } from "../editing/pptxSlideReference";
import type { PptxGraphicShape } from "../model/pptxGraphicShapes";
import type { PptxTextShape } from "../model/pptxModel";
import type { PptxRenderItem, ShapeBox } from "../render/pptxShapeTreeRenderer";
import { slideFixture, textShapeFixture, type EmuBox } from "./pptxFixtures";

const EMU: EmuBox = { xEmu: 0, yEmu: 0, cxEmu: 1000, cyEmu: 500 };
const BOX: ShapeBox = { leftPx: 0, topPx: 0, widthPx: 100, heightPx: 50 };

/** 两段的文本框：第二段沿用第一段的格式，只换文字。 */
function twoParagraphs(shapeId: string, first: string, second: string): PptxTextShape {
  const shape = textShapeFixture(shapeId, EMU, first);
  const [p0] = shape.paragraphs;
  const p1 = {
    ...p0,
    id: `${shapeId}-p1`,
    runs: [{ ...p0.runs[0], id: `${shapeId}-p1-r0`, text: second }],
  };
  return { ...shape, paragraphs: [p0, p1] };
}

function textItem(shape: PptxTextShape): PptxRenderItem {
  return { kind: "text", key: `t-${shape.shapeId}`, shape, box: BOX };
}

const BLOCK: PptxRenderItem = {
  kind: "graphic",
  key: "g-block",
  shape: { shapeId: "block" } as PptxGraphicShape,
  box: BOX,
};

describe("objectsReferenceText", () => {
  it("对象之间空一行，同一个对象里的段落只换行", () => {
    const items = [
      textItem(twoParagraphs("1", "标题", "副标题")),
      textItem(textShapeFixture("2", EMU, "正文")),
    ];
    expect(objectsReferenceText(items)).toBe("标题\n副标题\n\n正文");
  });

  it("没有文字的对象不留空行", () => {
    const items = [
      textItem(textShapeFixture("1", EMU, "标题")),
      BLOCK,
      textItem(textShapeFixture("2", EMU, "  ")),
      textItem(textShapeFixture("3", EMU, "正文")),
    ];
    expect(objectsReferenceText(items)).toBe("标题\n\n正文");
  });

  it("只选了没有文字的对象时是空串", () => {
    expect(objectsReferenceText([BLOCK])).toBe("");
  });
});

describe("slideReferenceText", () => {
  it("整页同样按对象空行分开", () => {
    const slide = slideFixture(0, [
      twoParagraphs("1", "标题", "副标题"),
      textShapeFixture("2", EMU, "正文"),
    ]);
    expect(slideReferenceText(slide)).toBe("标题\n副标题\n\n正文");
  });
});
