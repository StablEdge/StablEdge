import { describe, expect, it } from "vitest";

import { paragraphIndentCss } from "../../ui/docxIndent";
import type { DocxParagraphStyle } from "../../../../generated/commands";

const PX_PER_PT = 96 / 72;

function styleOf(partial: Partial<DocxParagraphStyle>): DocxParagraphStyle {
  return { align: "left", ...partial };
}

describe("paragraphIndentCss（字符缩进/悬挂缩进）", () => {
  it("字符单位优先于 twips 且随字号缩放（em）", () => {
    const css = paragraphIndentCss(
      styleOf({ firstLineIndentTwips: 420, firstLineIndentChars: 200 }),
    );
    expect(css.textIndent).toBe("2em");
  });

  it("显式 0 字符缩进能取消样式表继承的首行缩进（0 字符视同未写，回落同名 twips=0）", () => {
    const css = paragraphIndentCss(styleOf({ firstLineIndentTwips: 0, firstLineIndentChars: 0 }));
    expect(css.textIndent).toBe("0px");
  });

  it("悬挂缩进给负 text-indent 并优先于 firstLine", () => {
    const css = paragraphIndentCss(
      styleOf({ leftIndentTwips: 600, hangingIndentTwips: 300, firstLineIndentTwips: 420 }),
    );
    expect(css.marginLeft).toBe(`${(600 / 1440) * 96}px`);
    expect(css.textIndent).toBe(`${(-300 / 1440) * 96}px`);
    // 悬挂量（正的长度）给段落边框用：边框盒的左缘在伸出去的首行外面。
    expect(css.hanging).toBe(`${(300 / 1440) * 96}px`);
    expect(paragraphIndentCss(styleOf({ firstLineIndentTwips: 420 })).hanging).toBeUndefined();
  });

  it("WPS 实测：左右字符按文档默认字号，首行字符按本段字号", () => {
    // v1/v3：leftChars=300 → 3×10.5pt（默认字号），与本段 16pt 无关；firstLineChars=200 → 2×16pt。
    const css = paragraphIndentCss(
      styleOf({ leftIndentChars: 300, leftIndentTwips: 630, firstLineIndentChars: 200 }),
      {
        defaultSizeHalfPt: 21,
        paragraphSizeHalfPt: 32,
      },
    );
    expect(css.marginLeft).toBe(`${3 * 10.5 * PX_PER_PT}px`);
    expect(css.textIndent).toBe(`${2 * 16 * PX_PER_PT}px`);
  });

  it("WPS 实测：0 字符回落 twips（leftChars=0 left=840 → 42pt）", () => {
    const css = paragraphIndentCss(
      styleOf({
        leftIndentChars: 0,
        leftIndentTwips: 840,
        firstLineIndentChars: 0,
        firstLineIndentTwips: 480,
      }),
      { defaultSizeHalfPt: 21, paragraphSizeHalfPt: 21 },
    );
    expect(css.marginLeft).toBe(`${42 * PX_PER_PT}px`);
    expect(css.textIndent).toBe(`${24 * PX_PER_PT}px`);
  });

  it("编号段 firstLineChars=0 不回落首行 twips（编号级别缩进未解析，保持首行 0）", () => {
    const style = styleOf({ firstLineIndentChars: 0, firstLineIndentTwips: 420 });
    const ctx = { defaultSizeHalfPt: 21, paragraphSizeHalfPt: 24 };
    expect(paragraphIndentCss(style, { ...ctx, numbered: true }).textIndent).toBe("0px");
    expect(paragraphIndentCss(style, ctx).textIndent).toBe(`${21 * PX_PER_PT}px`);
  });

  it("WPS 实测：hangingChars 时首行在 leftChars 处、续行再缩悬挂量；没有 leftChars 时 left twips 不计", () => {
    const ctx = { defaultSizeHalfPt: 21, paragraphSizeHalfPt: 32 };
    const withLeft = paragraphIndentCss(
      styleOf({
        leftIndentChars: 200,
        leftIndentTwips: 420,
        hangingIndentChars: 200,
        hangingIndentTwips: 420,
      }),
      ctx,
    );
    expect(withLeft.marginLeft).toBe(`${(21 + 32) * PX_PER_PT}px`);
    expect(withLeft.textIndent).toBe(`${-32 * PX_PER_PT}px`);
    const twipsLeft = paragraphIndentCss(
      styleOf({ leftIndentTwips: 840, hangingIndentChars: 150, hangingIndentTwips: 315 }),
      ctx,
    );
    expect(twipsLeft.marginLeft).toBe(`${24 * PX_PER_PT}px`);
    expect(twipsLeft.textIndent).toBe(`${-24 * PX_PER_PT}px`);
  });

  it("WPS 实测：字符网格下 1 字符再加 charSpace/4096 磅；本段不对齐网格时不加", () => {
    const ctx = {
      defaultSizeHalfPt: 21,
      paragraphSizeHalfPt: 32,
      gridType: "linesAndChars",
      gridCharSpace: 2048,
    };
    const css = paragraphIndentCss(
      styleOf({ leftIndentChars: 200, firstLineIndentChars: 200 }),
      ctx,
    );
    expect(css.marginLeft).toBe(`${2 * 11 * PX_PER_PT}px`);
    expect(css.textIndent).toBe(`${2 * 16.5 * PX_PER_PT}px`);
    const off = paragraphIndentCss(styleOf({ leftIndentChars: 200, snapToGrid: false }), ctx);
    expect(off.marginLeft).toBe(`${2 * 10.5 * PX_PER_PT}px`);
    const lines = paragraphIndentCss(styleOf({ leftIndentChars: 200 }), {
      ...ctx,
      gridType: "lines",
    });
    expect(lines.marginLeft).toBe(`${2 * 10.5 * PX_PER_PT}px`);
  });

  it("无缩进字段时全部 undefined", () => {
    const css = paragraphIndentCss(styleOf({}));
    expect(css.marginLeft).toBeUndefined();
    expect(css.marginRight).toBeUndefined();
    expect(css.textIndent).toBeUndefined();
    expect(css.hanging).toBeUndefined();
  });
});
