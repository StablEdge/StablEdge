import { describe, expect, it } from "vitest";

import { paginateDocxBlocks, updateDocxParagraph, type DocxModel } from "../../model/docxModel";
import { buildDocxChangeSet } from "../../model/docxRangeSave";

const baseModel: DocxModel = {
  page: {
    widthTwips: 12240,
    heightTwips: 15840,
    margin: {
      topTwips: 1440,
      rightTwips: 1440,
      bottomTwips: 1440,
      leftTwips: 1440,
    },
    backgroundColor: null,
    defaultFontFamily: null,
    defaultSizeHalfPt: null,
    defaultLineTwips: null,
    defaultLineRule: null,
    docGridLinePitchTwips: null,
  },
  blocks: [
    {
      kind: "paragraph",
      id: "p0",
      text: "旧文本",
      runs: [],
      numberingText: null,
      style: {
        align: "left",
        marginTopTwips: null,
        marginBottomTwips: null,
        lineTwips: null,
        lineRule: null,
        leftIndentTwips: null,
        rightIndentTwips: null,
        firstLineIndentTwips: null,
      },
    },
  ],
  images: [],
  twipsPerInch: 1440,
  sections: [],
};

describe("docxModel", () => {
  it("builds paragraph replace changes", () => {
    const next = updateDocxParagraph(baseModel, "p0", "新文本");
    const changeSet = buildDocxChangeSet(baseModel, next);

    expect(changeSet).toEqual({
      doc_kind: "docx",
      ops: [{ kind: "docx_replace_paragraph_text", paragraph_id: "p0", text: "新文本" }],
    });
  });

  it("paginates long documents", () => {
    const longModel: DocxModel = {
      ...baseModel,
      blocks: Array.from({ length: 60 }, (_, index) => ({
        kind: "paragraph",
        id: `p${index}`,
        text: `段落 ${index}`,
        runs: [],
        numberingText: null,
        style: {
          align: "left",
          marginTopTwips: null,
          marginBottomTwips: null,
          lineTwips: null,
          lineRule: null,
          leftIndentTwips: null,
          rightIndentTwips: null,
          firstLineIndentTwips: null,
        },
      })),
    };

    expect(paginateDocxBlocks(longModel).length).toBeGreaterThan(1);
  });
});
