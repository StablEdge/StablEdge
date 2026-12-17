import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { DocxTableBlock } from "../../ui/DocxTableBlock";
import {
  paragraph,
  paragraphElement,
  renderWithReview,
  run,
} from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

/**
 * 不含批注 / 修订的老文档：DOM 必须与第 2 期之前（基线 204d8651f）逐字一致，
 * 基线 HTML 由当时的 DocxParagraphBlock / DocxTableBlock 渲染采集。
 */

const LEGACY_RUN_STYLE = {
  bold: false,
  italic: false,
  underline: false,
  color: "112233",
  sizeHalfPt: 22,
  fontFamily: "宋体",
};

const LEGACY_PARAGRAPH = paragraph(
  "p1",
  [
    run("r1", "甲乙", { style: { ...LEGACY_RUN_STYLE, bold: true } }),
    run("r2", "\tAB", { style: { ...LEGACY_RUN_STYLE, latinFontFamily: "Arial" } }),
  ],
  { style: { align: "center", marginTopTwips: 120 } },
);

const LEGACY_TABLE: Extract<DocxBlock, { kind: "table" }> = {
  kind: "table",
  id: "tbl1",
  rows: [{ id: "row1", cells: [{ id: "c1", text: "格\t子", style: { sizeHalfPt: 21 } }] }],
};

const RUN_CSS =
  "font-style: normal; text-decoration: none; color: rgb(17, 34, 51); font-family: 宋体; font-size: 11pt; line-height: inherit;";
const TAB_HTML =
  '<span data-docx-tab="" contenteditable="false" style="display: inline-block; width: 48px;"></span>';

const PARAGRAPH_HTML =
  '<p data-docx-unit="p:p1" data-docx-block-id="p1" data-docx-block-index="1" contenteditable="false" class="outline-none" ' +
  'style="text-align: center; margin-top: 8px; margin-bottom: 0px; line-height: 13.2pt; font-family: 宋体; font-size: 11pt; white-space: pre-wrap; tab-size: 4;">' +
  `<span style="font-weight: 700; ${RUN_CSS}">甲乙</span>` +
  `<span style="font-weight: 400; ${RUN_CSS}"><span style="font-family: Arial; line-height: 0;">${TAB_HTML}AB</span></span></p>`;

const TABLE_HTML =
  '<table style="border-collapse: separate; border-spacing: 0px; table-layout: fixed; margin-left: 0px; margin-right: 0px;">' +
  '<tbody><tr data-docx-unit="t:tbl1:row1">' +
  '<td style="box-sizing: border-box; position: relative; vertical-align: top; font-size: 10.5pt; line-height: 12.6pt; white-space: pre-wrap; padding-top: 0px; padding-bottom: 0px;">' +
  `格${TAB_HTML}子</td></tr></tbody></table>`;

const tableElement = () => (
  <DocxTableBlock block={LEGACY_TABLE} sourceId="tbl1" defaultFontFamily={null} />
);

describe("legacy documents without review content", () => {
  it("renders paragraphs identically without a review provider", () => {
    const view = render(paragraphElement(LEGACY_PARAGRAPH));
    expect(view.container.innerHTML).toBe(PARAGRAPH_HTML);
  });

  it.each([DOCX_REVIEW_VIEW.MARKUP, DOCX_REVIEW_VIEW.FINAL, DOCX_REVIEW_VIEW.ORIGINAL])(
    "renders paragraphs identically inside the provider (%s view)",
    (reviewView) => {
      const view = renderWithReview(paragraphElement(LEGACY_PARAGRAPH), reviewView, {
        revisions: [],
      });
      expect(view.container.innerHTML).toBe(PARAGRAPH_HTML);
    },
  );

  it("renders tables without cell paragraphs identically", () => {
    const bare = render(tableElement());
    expect(bare.container.innerHTML).toBe(TABLE_HTML);
    bare.unmount();

    const wrapped = renderWithReview(tableElement(), DOCX_REVIEW_VIEW.MARKUP, { revisions: [] });
    expect(wrapped.container.innerHTML).toBe(TABLE_HTML);
  });
});
