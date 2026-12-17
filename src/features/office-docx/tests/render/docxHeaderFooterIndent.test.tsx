import { render } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import { paragraphIndentContext } from "../../linebreak/paragraphLines";
import type { DocxSectionChrome } from "../../ui/docxHeaderFooter";
import { DocxHeaderFooterMeasure } from "../../ui/DocxHeaderFooterMeasure";
import { paragraphIndentPx } from "../../ui/docxIndent";
import { headerFooterGridOf } from "../../ui/docxLayout";
import { paragraph, run } from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const PX_PER_PT = 96 / 72;

/** w_ed03018c 的页脚段：左 22.8 字（twips 4788）+ 首行 20 字（6400），第一个 run 16 磅，正文 14 磅。 */
function footerParagraph(): DocxBlock {
  const big = { ...run("r0", "X").style, sizeHalfPt: 32 };
  const text = { ...run("r1", "").style, sizeHalfPt: 28, bold: true };
  return paragraph(
    "hf1-p1",
    [run("r0", "X", { style: big }), run("r1", "阜新市人民政府发布", { style: text })],
    {
      style: {
        align: "right",
        leftIndentChars: 2280,
        leftIndentTwips: 4788,
        firstLineIndentChars: 2000,
        firstLineIndentTwips: 6400,
      },
    },
  );
}

function chrome(blocks: DocxBlock[]): DocxSectionChrome {
  return {
    headerPx: 40,
    footerPx: 50,
    titlePage: false,
    evenAndOdd: false,
    topFixed: false,
    bottomFixed: false,
    pageNumberStart: null,
    header: {},
    footer: { primary: blocks },
  };
}

describe("页眉页脚的字符单位缩进（WPS 实测 h1 / h2：左右 1 字 = 文档默认字号）", () => {
  it("页眉页脚网格不对齐行网格、没有字符网格增量，只带默认字号", () => {
    expect(headerFooterGridOf(21)).toEqual({
      pitchTwips: null,
      type: null,
      charSpace: null,
      defaultSizeHalfPt: 21,
    });
    expect(headerFooterGridOf(undefined).defaultSizeHalfPt).toBeNull();
  });

  it("左缩进按默认字号 10.5 磅算，首行缩进按本段第一个 run 的 16 磅算", () => {
    const block = footerParagraph() as Extract<DocxBlock, { kind: "paragraph" }>;
    const grid = headerFooterGridOf(21);
    const indent = paragraphIndentPx(
      block.style,
      paragraphIndentContext(block, grid, 32),
      16 * PX_PER_PT,
    );
    expect(indent.left).toBeCloseTo(22.8 * 10.5 * PX_PER_PT);
    expect(indent.first).toBeCloseTo(20 * 16 * PX_PER_PT);
  });

  it("测量流里的段落按默认字号缩进（不再按本段字号的 em）", () => {
    const { container } = render(
      <DocxHeaderFooterMeasure
        chrome={chrome([footerParagraph()])}
        widthPx={590}
        fontStyle={{ fontSize: "10.5pt" }}
        defaultFontFamily={null}
        grid={headerFooterGridOf(21)}
        measureRef={createRef<HTMLDivElement>()}
      />,
    );
    const p = container.querySelector<HTMLElement>("[data-docx-block-id='hf1-p1']");
    expect(p?.style.marginLeft).toMatch(/px$/);
    expect(parseFloat(p?.style.marginLeft ?? "")).toBeCloseTo(22.8 * 10.5 * PX_PER_PT, 3);
  });
});
