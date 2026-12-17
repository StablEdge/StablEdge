import { describe, expect, it, vi } from "vitest";

import type { DocxFontMetrics } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { paragraphBaselineRaisePt } from "../../ui/docxBaselineShift";
import { registerDocxFontMetrics, type DocxGridSpec } from "../../ui/docxLayout";
import { paragraphRunLineHeights } from "../../ui/docxRunLineHeights";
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
 * 混排字号的逐 run 行高与基线上移（规则与 WPS 实测数据见 docxRunLineHeights / docxBaselineShift）。
 * 测试字体：东亚行 = 1.0 × 1.3（12pt → 15.6pt、24pt → 31.2pt、9pt → 11.7pt）。
 * upm 取 2560：×1.3 在设计单位上向下取整，2560 × 1.3 = 3328 是整数，比例正好 1.3。
 */
const FONT = "逐行行高测试字体";
const METRICS: DocxFontMetrics = {
  unitsPerEm: 2560,
  hheaAscent: 2200,
  hheaDescent: -360,
  lineGap: 360,
  winAscent: 2200,
  winDescent: 360,
  hasCjkName: true,
};
registerDocxFontMetrics({ [FONT]: METRICS });

const BODY = { ...PLAIN_RUN_STYLE, fontFamily: FONT, sizeHalfPt: 24 };
const BIG = { ...BODY, sizeHalfPt: 48 };
const SMALL = { ...BODY, sizeHalfPt: 18 };
const PRIMARY_BODY = { fontFamily: FONT, latinFontFamily: null, sizeHalfPt: 24 };
const PRIMARY_BIG = { ...PRIMARY_BODY, sizeHalfPt: 48 };
const LINES_GRID: DocxGridSpec = { pitchTwips: 312, type: "lines" };
const FINAL = DOCX_REVIEW_VIEW.FINAL;

function spaced(runs: ReturnType<typeof run>[], spacing: object = {}) {
  return paragraph("p1", runs, { style: { align: "left", ...spacing } });
}

/** 行高（pt）：算出来的字符串可能带浮点尾数，按数值比。 */
function pt(value: unknown): number {
  return Number.parseFloat(String(value));
}

describe("paragraphRunLineHeights", () => {
  it("returns null when every run uses the primary font and size", () => {
    const block = spaced([run("r1", "正文", { style: BODY }), run("r2", "正文", { style: BODY })]);
    expect(paragraphRunLineHeights(block, FINAL, PRIMARY_BODY, null)).toBeNull();
  });

  it("gives each run its own line height and zeroes the paragraph strut", () => {
    const block = spaced([
      run("r1", "正文", { style: BODY }),
      run("r2", "大", { style: BIG }),
      run("r3", "小", { style: SMALL }),
    ]);
    const heights = paragraphRunLineHeights(block, FINAL, PRIMARY_BIG, null)!;
    expect(heights.paragraph).toBe(0);
    expect(pt(heights.runs.get("r1")!.lineHeight)).toBeCloseTo(15.6, 5);
    expect(pt(heights.runs.get("r2")!.lineHeight)).toBeCloseTo(31.2, 5);
    expect(pt(heights.runs.get("r3")!.lineHeight)).toBeCloseTo(11.7, 5);
    expect([...heights.runs.values()].map((box) => box.raisePt)).toEqual([0, 0, 0]);
  });

  it("settles multiples and the line grid per run", () => {
    const block = spaced([run("r1", "正文", { style: BODY }), run("r2", "大", { style: BIG })], {
      lineTwips: 360,
      lineRule: "auto",
    });
    const plain = paragraphRunLineHeights(block, FINAL, PRIMARY_BIG, null)!;
    expect(pt(plain.runs.get("r1")!.lineHeight)).toBeCloseTo(23.4, 5);
    expect(pt(plain.runs.get("r2")!.lineHeight)).toBeCloseTo(46.8, 5);
    // 多出的高度各自全在基线下方：文字比行盒正中高「自然行高 × 0.5 ÷ 2」。
    expect(plain.runs.get("r1")!.raisePt).toBeCloseTo(3.9, 2);
    expect(plain.runs.get("r2")!.raisePt).toBeCloseTo(7.8, 2);
    const single = spaced([run("r1", "正文", { style: BODY }), run("r2", "大", { style: BIG })]);
    const gridded = paragraphRunLineHeights(single, FINAL, PRIMARY_BIG, LINES_GRID)!;
    expect(pt(gridded.runs.get("r1")!.lineHeight)).toBeCloseTo(15.6, 5);
    expect(pt(gridded.runs.get("r2")!.lineHeight)).toBeCloseTo(31.2, 5);
    expect(gridded.runs.get("r2")!.raisePt).toBe(0);
  });

  it("does not let larger whitespace or hidden runs raise a line", () => {
    const block = spaced([
      run("r1", "正文", { style: BODY }),
      run("r2", "  ", { style: BIG }),
      run("r3", " ", { style: SMALL }),
      run("r4", "", { style: BIG, revision: rev("del"), deletedText: "删" }),
    ]);
    // 最终版：大字号的被删文字不显示，大字号的空格不撑高，正文和小字号空格各按自己的行高。
    const final = paragraphRunLineHeights(block, FINAL, PRIMARY_BIG, null)!;
    expect(pt(final.runs.get("r1")!.lineHeight)).toBeCloseTo(15.6, 5);
    expect(final.runs.get("r2")!.lineHeight).toBe(0);
    expect(pt(final.runs.get("r3")!.lineHeight)).toBeCloseTo(11.7, 5);
    // 与主 run 同字号、这个视图下没有内容的 run 不单列：继承段落的 0。
    expect(final.runs.has("r4")).toBe(false);
    const markup = paragraphRunLineHeights(block, DOCX_REVIEW_VIEW.MARKUP, PRIMARY_BIG, null)!;
    expect(markup.runs.get("r2")!.lineHeight).toBe(0);
    expect(pt(markup.runs.get("r4")!.lineHeight)).toBeCloseTo(31.2, 5);
  });

  it("keeps the paragraph line height for exact spacing and silences the other runs", () => {
    const block = spaced([run("r1", "正文", { style: BODY }), run("r2", "大", { style: BIG })], {
      lineTwips: 400,
      lineRule: "exact",
    });
    const heights = paragraphRunLineHeights(block, FINAL, PRIMARY_BIG, null)!;
    expect(heights.paragraph).toBeUndefined();
    expect(heights.runs.get("r1")).toEqual({ lineHeight: 0, raisePt: 0 });
    expect(heights.runs.has("r2")).toBe(false);
  });
});

describe("paragraphBaselineRaisePt", () => {
  const raise = (spacing: object, grid: DocxGridSpec | null = null) =>
    paragraphBaselineRaisePt(spacing, PRIMARY_BODY, "正文", grid);

  it("is zero for single spacing and for grid-aligned paragraphs", () => {
    expect(raise({})).toBe(0);
    expect(raise({ lineTwips: 240, lineRule: "auto" })).toBe(0);
    expect(raise({ lineTwips: 360, lineRule: "auto" }, LINES_GRID)).toBe(0);
  });

  it("moves the text up by half the extra height for multiples off the grid", () => {
    // 1.5 倍：行高 23.4pt，多出的 7.8pt 全在基线下方 → 比 CSS 的上下均分上移 3.9pt。
    expect(raise({ lineTwips: 360, lineRule: "auto" })).toBeCloseTo(3.9, 2);
    expect(raise({ lineTwips: 360, lineRule: "auto", snapToGrid: false }, LINES_GRID)).toBeCloseTo(
      3.9,
      2,
    );
  });

  it("moves the text down by half the extra height when the minimum applies", () => {
    expect(raise({ lineTwips: 400, lineRule: "atLeast" })).toBeCloseTo(-2.2, 2);
    expect(raise({ lineTwips: 400, lineRule: "atLeast" }, LINES_GRID)).toBeCloseTo(-2.2, 2);
    expect(raise({ lineTwips: 240, lineRule: "atLeast" })).toBe(0);
    // 网格取整后的行高（31.2pt）大于最小值：行高由网格定，上下均分。
    expect(raise({ lineTwips: 400, lineRule: "atLeast" }, { pitchTwips: 624, type: "lines" })).toBe(
      0,
    );
  });

  it("leaves exact spacing alone when font metrics cannot be measured (no layout)", () => {
    expect(raise({ lineTwips: 400, lineRule: "exact" })).toBe(0);
  });
});

describe("rendering", () => {
  it("writes per-run line heights for a mixed-size paragraph", () => {
    const block = spaced([run("r1", "正文", { style: BODY }), run("r2", "大", { style: BIG })]);
    const view = renderWithReview(paragraphElement(block), FINAL);
    const p = view.container.querySelector("p")!;
    const spans = p.querySelectorAll<HTMLElement>(":scope > span");
    expect(p.style.lineHeight).toBe("0");
    expect(pt(spans[0]!.style.lineHeight)).toBeCloseTo(15.6, 5);
    expect(pt(spans[1]!.style.lineHeight)).toBeCloseTo(31.2, 5);
    expect(p.hasAttribute("data-docx-line-raise")).toBe(false);
    // 分页用的自然行高（px）写在各 run 上，段落自己不写。
    expect(p.hasAttribute("data-docx-line-natural")).toBe(false);
    expect(spans[0]!.getAttribute("data-docx-line-natural")).toBe("20.8");
    expect(spans[1]!.getAttribute("data-docx-line-natural")).toBe("41.6");
    view.unmount();
  });

  it("raises the text of a 1.5-line paragraph and records the amount in px", () => {
    const block = spaced([run("r1", "正文", { style: BODY })], {
      lineTwips: 360,
      lineRule: "auto",
    });
    const view = renderWithReview(paragraphElement(block), FINAL);
    const p = view.container.querySelector("p")!;
    const span = p.querySelector<HTMLElement>(":scope > span")!;
    expect(Number.parseFloat(p.style.lineHeight)).toBeCloseTo(23.4, 5);
    expect(p.getAttribute("data-docx-line-raise")).toBe("5.2");
    expect(span.style.verticalAlign).toBe("3.9pt");
    expect(span.style.lineHeight).toBe("0");
    view.unmount();
  });

  it("moves the line box, not the text, for a mixed-size 1.5-line paragraph", () => {
    const block = spaced([run("r1", "正文", { style: BODY }), run("r2", "大", { style: BIG })], {
      lineTwips: 360,
      lineRule: "auto",
    });
    const view = renderWithReview(paragraphElement(block), FINAL);
    const p = view.container.querySelector("p")!;
    const box = p.querySelector<HTMLElement>(":scope > span")!;
    const text = box.querySelector<HTMLElement>(":scope > span")!;
    expect(p.style.lineHeight).toBe("0");
    expect(p.hasAttribute("data-docx-line-raise")).toBe(false);
    // 外层承担行盒并下移，内层文字移回段落基线：大小字仍共用一条基线。
    expect(Number.parseFloat(box.style.lineHeight)).toBeCloseTo(23.4, 5);
    expect(box.style.verticalAlign).toBe("-3.9pt");
    expect(box.getAttribute("data-docx-line-raise")).toBe("5.2");
    expect(box.getAttribute("data-docx-line-natural")).toBe("20.8");
    expect(text.hasAttribute("data-docx-line-natural")).toBe(false);
    expect(text.style.lineHeight).toBe("0");
    expect(text.style.verticalAlign).toBe("3.9pt");
    expect(text.textContent).toBe("正文");
    view.unmount();
  });

  it("leaves a single-spaced paragraph untouched", () => {
    const view = renderWithReview(
      paragraphElement(spaced([run("r1", "正文", { style: BODY })])),
      FINAL,
    );
    const p = view.container.querySelector("p")!;
    const span = p.querySelector<HTMLElement>(":scope > span")!;
    expect(pt(p.style.lineHeight)).toBeCloseTo(15.6, 5);
    expect(span.style.lineHeight).toBe("inherit");
    expect(span.style.verticalAlign).toBe("");
    expect(p.hasAttribute("data-docx-line-raise")).toBe(false);
    view.unmount();
  });
});
