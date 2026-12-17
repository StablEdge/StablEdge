import { describe, expect, it } from "vitest";
import { commitParagraph } from "../editing/pptxCommit";
import { PPTX_ALIGN, PPTX_ANCHOR } from "../constants";
import type { PptxModel, PptxRunStyle } from "../model/pptxModel";
import type { PptxTableShape } from "../model/pptxTable";

function style(): PptxRunStyle {
  return {
    fontFamily: "Calibri",
    fontSizeHpt: 1800,
    bold: false,
    italic: false,
    underline: false,
    colorHex: "#000000",
    shadow: null,
  };
}

const EMPTY_METRICS = {
  marginLeftEmu: null,
  indentEmu: null,
  spaceBeforePct: null,
  spaceBeforePt: null,
  spaceAfterPct: null,
  spaceAfterPt: null,
  lineSpacingPct: null,
  lineSpacingPt: null,
};

function table(tableId: string, text: string): PptxTableShape {
  const pid = `${tableId}-r0c0-p0`;
  return {
    shapeId: tableId,
    name: "",
    xEmu: 0,
    yEmu: 0,
    cxEmu: 1000,
    cyEmu: 500,
    colWidthsEmu: [1000],
    rowHeightsEmu: [500],
    rows: [
      [
        {
          id: `${tableId}-r0c0`,
          colSpan: 1,
          rowSpan: 1,
          merged: false,
          fillColor: null,
          borders: { left: null, right: null, top: null, bottom: null },
          insets: { leftEmu: 0, rightEmu: 0, topEmu: 0, bottomEmu: 0 },
          anchor: PPTX_ANCHOR.TOP,
          paragraphs: [
            {
              id: pid,
              align: PPTX_ALIGN.LEFT,
              bullet: false,
              bulletColorHex: null,
              metrics: EMPTY_METRICS,
              runs: [{ id: `${pid}-r0`, text, style: style() }],
            },
          ],
        },
      ],
    ],
  };
}

function model(tables: PptxTableShape[]): PptxModel {
  return {
    slideWidthEmu: 12192000,
    slideHeightEmu: 6858000,
    slides: [
      {
        index: 0,
        partName: "ppt/slides/slide1.xml",
        graphics: [],
        shapes: [],
        images: [],
        tables,
        charts: [],
        background: null,
      },
    ],
    theme: { colors: { dk1: "#000000", lt1: "#ffffff" }, majorLatin: null, minorLatin: null },
  };
}

describe("commitParagraph (table cell)", () => {
  it("updates the matching table cell paragraph text by id", () => {
    const before = model([table("9", "old")]);
    const after = commitParagraph(before, 0, "9", "9-r0c0-p0", [
      { id: "9-r0c0-p0-r0", text: "new" },
    ]);
    expect(after.slides[0].tables[0].rows[0][0].paragraphs[0].runs[0].text).toBe("new");
    // 原模型不可变
    expect(before.slides[0].tables[0].rows[0][0].paragraphs[0].runs[0].text).toBe("old");
  });

  it("preserves run style while replacing text", () => {
    const before = model([table("9", "old")]);
    const after = commitParagraph(before, 0, "9", "9-r0c0-p0", [{ id: "9-r0c0-p0-r0", text: "x" }]);
    expect(after.slides[0].tables[0].rows[0][0].paragraphs[0].runs[0].style.fontFamily).toBe(
      "Calibri",
    );
  });

  it("leaves other tables untouched", () => {
    const before = model([table("9", "a"), table("10", "b")]);
    const after = commitParagraph(before, 0, "9", "9-r0c0-p0", [{ id: "9-r0c0-p0-r0", text: "z" }]);
    expect(after.slides[0].tables[1].rows[0][0].paragraphs[0].runs[0].text).toBe("b");
  });
});
