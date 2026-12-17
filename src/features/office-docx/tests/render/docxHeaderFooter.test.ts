import { describe, expect, it } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import {
  docxPageAreaResolver,
  headerFooterEntries,
  headerFooterVariant,
  sectionFirstPageOdd,
  sectionPageNumbering,
  type DocxSectionChrome,
  type DocxSectionView,
} from "../../ui/docxHeaderFooter";

const BLOCKS = [{ id: "hf0-p0" }] as unknown as DocxBlock[];

function chrome(partial: Partial<DocxSectionChrome> = {}): DocxSectionChrome {
  return {
    headerPx: 40,
    footerPx: 50,
    titlePage: false,
    evenAndOdd: false,
    topFixed: false,
    bottomFixed: false,
    pageNumberStart: null,
    header: { primary: BLOCKS },
    footer: { primary: BLOCKS },
    ...partial,
  };
}

function view(partial: Partial<DocxSectionChrome> | null): DocxSectionView {
  return {
    page: {} as DocxSectionView["page"],
    blocks: [],
    offset: 0,
    chrome: partial ? chrome(partial) : null,
  };
}

const GEOMETRY = { pageHeight: 1000, paddingTop: 60, paddingBottom: 60 };

describe("页眉页脚挤占正文区（WPS 实测 y47）", () => {
  it("每页用哪一套：首页不同优先，其次奇偶页不同按页码，其余用默认那套", () => {
    expect(headerFooterVariant(chrome(), 0, true)).toBe("primary");
    expect(headerFooterVariant(chrome({ titlePage: true }), 0, true)).toBe("first");
    expect(headerFooterVariant(chrome({ titlePage: true }), 1, true)).toBe("primary");
    const evenOdd = chrome({ evenAndOdd: true });
    expect([0, 1, 2, 3].map((index) => headerFooterVariant(evenOdd, index, true))).toEqual([
      "primary",
      "even",
      "primary",
      "even",
    ]);
    // 本节第一页是偶数页码：反过来。
    expect([0, 1, 2].map((index) => headerFooterVariant(evenOdd, index, false))).toEqual([
      "even",
      "primary",
      "even",
    ]);
    // 没开奇偶页不同时，偶数页也用默认那套。
    expect(headerFooterVariant(chrome(), 1, true)).toBe("primary");
  });

  it("各节第一页的奇偶：接着前面各节的页数；写了起始页码的按起始页码（y47_hf_restart）", () => {
    // 没有奇偶页不同的文档恒为 true，页数变化不引起重新分页。
    expect(sectionFirstPageOdd([view({}), view({})], [1, 3])).toEqual([true, true]);
    const evenOdd = { evenAndOdd: true };
    expect(sectionFirstPageOdd([view(evenOdd), view(evenOdd), view(evenOdd)], [1, 2, 1])).toEqual([
      true,
      false,
      false,
    ]);
    // 第二节从 1 重新编：虽然是第 2 张纸，按奇数页算。
    expect(
      sectionFirstPageOdd([view(evenOdd), view({ ...evenOdd, pageNumberStart: 1 })], [1, 6]),
    ).toEqual([true, true]);
    // 还没量到页数的节按一页算。
    expect(sectionFirstPageOdd([view(evenOdd), view(evenOdd)], [])).toEqual([true, false]);
  });

  it("正文区顶 = max(上边距, 页眉距边界 + 页眉高)，底同理；没超出页边距不挤占", () => {
    const short = docxPageAreaResolver(
      GEOMETRY,
      chrome(),
      { "header:primary": 15, "footer:primary": 8 },
      true,
    );
    expect(short(0)).toEqual({ paddingTop: 60, paddingBottom: 60, contentHeight: 880 });
    const tall = docxPageAreaResolver(
      GEOMETRY,
      chrome(),
      { "header:primary": 32, "footer:primary": 24 },
      true,
    );
    expect(tall(0)).toEqual({ paddingTop: 72, paddingBottom: 74, contentHeight: 854 });
  });

  it("首页 / 偶数页各按自己那套的高度；缺那一套的页按没有页眉页脚算", () => {
    const areaOf = docxPageAreaResolver(
      GEOMETRY,
      chrome({
        titlePage: true,
        evenAndOdd: true,
        header: { primary: BLOCKS, first: BLOCKS },
        footer: { primary: BLOCKS },
      }),
      { "header:primary": 30, "header:first": 60, "footer:primary": 10 },
      true,
    );
    expect(areaOf(0).paddingTop).toBe(100);
    // 第 2 页是偶数页，没有 even 那套：不挤占。
    expect(areaOf(1)).toEqual({ paddingTop: 60, paddingBottom: 60, contentHeight: 880 });
    expect(areaOf(2).paddingTop).toBe(70);
    // 同一套的结果是同一个对象。
    expect(areaOf(4)).toBe(areaOf(2));
  });

  it("上 / 下边距写成负数：那一侧正文区固定，不挤占（y47_hf_negative）", () => {
    const heights = { "header:primary": 80, "footer:primary": 80 };
    const fixed = docxPageAreaResolver(
      GEOMETRY,
      chrome({ topFixed: true, bottomFixed: true }),
      heights,
      true,
    );
    expect(fixed(0)).toEqual({ paddingTop: 60, paddingBottom: 60, contentHeight: 880 });
    const topOnly = docxPageAreaResolver(GEOMETRY, chrome({ topFixed: true }), heights, true);
    expect(topOnly(0)).toEqual({ paddingTop: 60, paddingBottom: 130, contentHeight: 810 });
  });

  it("各节的页码：写了起始页码从它起，没写接着上一节编；全文页数是各节之和（hf_misc）", () => {
    expect(sectionPageNumbering([view({}), view({}), view({})], [2, 3, 1])).toEqual([
      { first: 1, total: 6 },
      { first: 3, total: 6 },
      { first: 6, total: 6 },
    ]);
    // 第二节从 1 重编，第三节接着第二节；起始页码可以是 0。
    expect(
      sectionPageNumbering(
        [view({ pageNumberStart: 0 }), view({ pageNumberStart: 1 }), view({})],
        [2, 3, 1],
      ).map((item) => item.first),
    ).toEqual([0, 1, 4]);
    // 没有页眉页脚的节写的起始页码也算，后面的节接着它编。
    expect(
      sectionPageNumbering([{ ...view(null), pageNumberStart: 5 }, view({})], [2, 1]).map(
        (item) => item.first,
      ),
    ).toEqual([5, 7]);
    // 还没量到页数的节按一页算。
    expect(sectionPageNumbering([view({}), view({})], [])).toEqual([
      { first: 1, total: 2 },
      { first: 2, total: 2 },
    ]);
  });

  it("要量高度的只有实际引用到的那几套", () => {
    expect(
      headerFooterEntries(
        chrome({ header: { first: BLOCKS }, footer: { primary: BLOCKS, even: BLOCKS } }),
      ).map(([key]) => key),
    ).toEqual(["header:first", "footer:primary", "footer:even"]);
  });
});
