import { describe, expect, it, vi } from "vitest";

import type { DocxBlock, DocxFontMetrics } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW, type DocxReviewView } from "../../constants";
import { registerDocxFontMetrics } from "../../ui/docxLayout";
import { DocxTableBlock } from "../../ui/DocxTableBlock";
import { lineScriptText } from "../../ui/review/docxReviewModel";
import {
  paragraph,
  paragraphElement,
  PLAIN_RUN_STYLE,
  renderWithReview,
  rev,
  run,
} from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

/**
 * 分页按真实 DOM 测量，只有「行高按东亚还是西文规则」取决于文字：
 * 要按当前视图实际显示的文字判断（带标记 / 原始版会显示被删文字、原始版隐藏插入文字）。
 */

const FONT = "评审行高测试字体";
// 东亚行 = 1.0 × 1.3 → 11pt × 1.3 = 14.3pt；西文行 = (2200 + 360 + 360) / 2560 → 12.546875pt。
// upm 取 2560：东亚行的 ×1.3 在设计单位上向下取整，2560 × 1.3 = 3328 是整数，比例正好 1.3。
const METRICS: DocxFontMetrics = {
  unitsPerEm: 2560,
  hheaAscent: 2200,
  hheaDescent: -360,
  lineGap: 360,
  winAscent: 2200,
  winDescent: 360,
  hasCjkName: false,
};
registerDocxFontMetrics({ [FONT]: METRICS });
const EAST_ASIAN_LINE = "14.3pt";
const LATIN_LINE = "12.546875pt";

const STYLE = { ...PLAIN_RUN_STYLE, fontFamily: FONT };

/** 西文改中文：最终版「abc」，被删的是「中文」。 */
function latinWithDeletedCjk() {
  return [
    run("r1", "abc", { style: STYLE }),
    run("r2", "", { style: STYLE, revision: rev("del"), deletedText: "中文" }),
  ];
}

/** 西文后插入中文：最终版「abc中文」，原始版只有「abc」。 */
function latinWithInsertedCjk() {
  return [
    run("r1", "abc", { style: STYLE }),
    run("r2", "中文", { style: STYLE, revision: rev("ins") }),
  ];
}

describe("lineScriptText", () => {
  it("returns the final text in the final view or when no run carries a content revision", () => {
    const runs = latinWithDeletedCjk();
    expect(lineScriptText(runs, "abc", DOCX_REVIEW_VIEW.FINAL)).toBe("abc");
    const plain = [run("r1", "甲", { formatChange: { id: "f1", author: "张三" } })];
    expect(lineScriptText(plain, "worker 口径", DOCX_REVIEW_VIEW.MARKUP)).toBe("worker 口径");
  });

  it("includes deleted text in markup and original, and drops insertions in original", () => {
    expect(lineScriptText(latinWithDeletedCjk(), "abc", DOCX_REVIEW_VIEW.MARKUP)).toBe("abc中文");
    expect(lineScriptText(latinWithDeletedCjk(), "abc", DOCX_REVIEW_VIEW.ORIGINAL)).toBe("abc中文");
    expect(lineScriptText(latinWithInsertedCjk(), "abc中文", DOCX_REVIEW_VIEW.ORIGINAL)).toBe(
      "abc",
    );
  });
});

function paragraphLineHeight(runs: ReturnType<typeof latinWithDeletedCjk>, view: DocxReviewView) {
  const view_ = renderWithReview(paragraphElement(paragraph("p1", runs)), view);
  const value = view_.container.querySelector("p")!.style.lineHeight;
  view_.unmount();
  return value;
}

describe("paragraph line height follows the displayed text", () => {
  it.each([
    [DOCX_REVIEW_VIEW.FINAL, LATIN_LINE],
    [DOCX_REVIEW_VIEW.MARKUP, EAST_ASIAN_LINE],
    [DOCX_REVIEW_VIEW.ORIGINAL, EAST_ASIAN_LINE],
  ])("deleted CJK text in the %s view → %s", (view, expected) => {
    expect(paragraphLineHeight(latinWithDeletedCjk(), view)).toBe(expected);
  });

  it.each([
    [DOCX_REVIEW_VIEW.FINAL, EAST_ASIAN_LINE],
    [DOCX_REVIEW_VIEW.MARKUP, EAST_ASIAN_LINE],
    [DOCX_REVIEW_VIEW.ORIGINAL, LATIN_LINE],
  ])("inserted CJK text in the %s view → %s", (view, expected) => {
    expect(paragraphLineHeight(latinWithInsertedCjk(), view)).toBe(expected);
  });

  it("applies the same rule to table cells rendered by runs", () => {
    const table: Extract<DocxBlock, { kind: "table" }> = {
      kind: "table",
      id: "tbl1",
      rows: [
        {
          id: "row1",
          cells: [
            {
              id: "c1",
              text: "abc",
              style: { fontFamily: FONT, sizeHalfPt: 22 },
              paragraphs: [paragraph("c1-p1", latinWithDeletedCjk())],
            },
          ],
        },
      ],
    };
    const element = <DocxTableBlock block={table} sourceId="tbl1" defaultFontFamily={null} />;
    const lineOf = (view: DocxReviewView) => {
      const rendered = renderWithReview(element, view);
      const value = rendered.container.querySelector("td")!.style.lineHeight;
      rendered.unmount();
      return value;
    };

    expect(lineOf(DOCX_REVIEW_VIEW.FINAL)).toBe(LATIN_LINE);
    expect(lineOf(DOCX_REVIEW_VIEW.MARKUP)).toBe(EAST_ASIAN_LINE);
  });
});
