import { Fragment, type CSSProperties, type ReactNode } from "react";

import type { DocxRun, DocxRunRuby } from "../../../generated/commands";
import type { LbCharLayout } from "../linebreak/paragraphLines";
import { fontContentMetrics } from "./docxBaselineShift";
import { cssFontFamily } from "./docxFontStack";
import { fontWinMetrics, naturalLineOf } from "./docxLayout";
import { colorValue, fontSizeValue } from "./docxRenderStyles";

/**
 * 注音（w:ruby）的版面：run 的 text 是被注字，注音字（run.ruby）缩小后画在被注字上方，这一行跟着加高。
 * - 行高（rubyExtraPt）：被注字的自然行高加上注音字顶高出行顶的部分，再照常乘倍数 / 吸附网格（docxRunLineHeights）；
 * - 宽度：注音比被注字宽时被注字均匀撑开到注音宽，整个注音 run 不拆行（linebreak/rubyChars）；
 * - 注音字绝对定位，不占行内位置、不进可编辑文字（readEditableText 跳过 data-docx-ruby-text），
 *   分页量行盒时临时隐藏（docxLineBoxes），只按被注字与行高结算。
 */

/** 字体度量缺失时的回退（每 em）：常见日文 / 中文字体（MS 明朝、宋体）的上伸 / 下伸。 */
const FALLBACK_METRICS = { ascent: 0.86, descent: 0.14 };

/** w:rubyAlign → 注音字在被注字上方的排法（flex justify-content）；没写或不认识按居中。 */
const RUBY_JUSTIFY: Record<string, CSSProperties["justifyContent"]> = {
  left: "flex-start",
  right: "flex-end",
  rightVertical: "flex-end",
  distributeLetter: "space-between",
  distributeSpace: "space-around",
};

interface BaseFont {
  fontFamily: string | null | undefined;
  latinFontFamily: string | null | undefined;
  sizeHalfPt: number | null | undefined;
}

/** 注音基线高出被注字基线多少 pt：w:hpsRaise；没写时取被注字字号。 */
export function rubyRaisePt(ruby: DocxRunRuby, baseSizeHalfPt: number | null | undefined): number {
  return (ruby.raiseHalfPt ?? baseSizeHalfPt ?? 0) / 2;
}

/**
 * 注音让这一行多出来的高度（pt）：注音字顶 = 被注字基线上方 raise + 注音字 win 上伸；被注字的自然行里基线在行顶下
 * 「(自然行高 − win 上下伸之和 × 字号) / 2 + win 上伸 × 字号」处；注音字顶高出行顶的部分就是多出来的。
 * t_tdf49073（24pt 被注字、5pt 注音、raise 23pt、18pt 网格）、t_61470（11 / 11pt、raise 10pt、18pt 网格）、
 * q1_rare（12 / 12pt、raise 11pt、15.6pt 网格）：自然行高加上它再吸附网格，得 WPS 的 36 / 36 / 31.2pt。
 */
export function rubyExtraPt(run: DocxRun, font: BaseFont, text: string): number {
  const ruby = run.ruby;
  if (!ruby?.text || !font.sizeHalfPt) return 0;
  const { naturalPt } = naturalLineOf(font.fontFamily, font.sizeHalfPt, text, font.latinFontFamily);
  if (naturalPt == null) return 0;
  const basePt = font.sizeHalfPt / 2;
  const base = fontWinMetrics(font.fontFamily) ?? FALLBACK_METRICS;
  const baseline = (naturalPt - basePt * (base.ascent + base.descent)) / 2 + basePt * base.ascent;
  const rubyPt = (ruby.style.sizeHalfPt ?? font.sizeHalfPt) / 2;
  const rubyFont = fontWinMetrics(ruby.style.fontFamily ?? font.fontFamily) ?? FALLBACK_METRICS;
  const top = rubyRaisePt(ruby, font.sizeHalfPt) + rubyPt * rubyFont.ascent;
  return Math.max(0, Math.round((top - baseline) * 100) / 100);
}

/**
 * 注音字的位置：相对被注字的行内盒（position: relative）绝对定位，左右与被注字对齐。
 * 行内盒的底是被注字内容区的底（基线下 descent × 字号）；注音盒 line-height 0、高 0，
 * 它的基线在盒底下方「(ascent − descent) / 2 × 注音字号」处——两者折算后注音基线正好在被注字基线上方 raise。
 */
function rubyTextStyle(run: DocxRun, ruby: DocxRunRuby): CSSProperties {
  const rubyFamily = ruby.style.fontFamily ?? run.style.fontFamily;
  const base = fontContentMetrics(run.style.fontFamily) ?? FALLBACK_METRICS;
  const own = fontContentMetrics(rubyFamily) ?? FALLBACK_METRICS;
  const baseDescentPt = (base.descent * (run.style.sizeHalfPt ?? 0)) / 2;
  const raisePt = rubyRaisePt(ruby, run.style.sizeHalfPt);
  const bias = (own.ascent - own.descent) / 2;
  return {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: `calc(${Math.round((baseDescentPt + raisePt) * 100) / 100}pt + ${Math.round(bias * 1000) / 1000}em)`,
    display: "flex",
    justifyContent: RUBY_JUSTIFY[ruby.align ?? ""] ?? "center",
    lineHeight: 0,
    whiteSpace: "nowrap",
    textIndent: 0,
    textDecoration: "none",
    fontFamily: cssFontFamily(rubyFamily),
    fontSize: fontSizeValue(ruby.style.sizeHalfPt),
    fontWeight: ruby.style.bold ? 700 : 400,
    fontStyle: ruby.style.italic ? "italic" : "normal",
    color: ruby.style.color ? colorValue(ruby.style.color) : undefined,
    userSelect: "none",
    pointerEvents: "none",
  };
}

/** 两端分散时每个字是一个 flex 项；其余排法整串一个。 */
function rubyLetters(ruby: DocxRunRuby): ReactNode {
  if (ruby.align !== "distributeLetter" && ruby.align !== "distributeSpace") return ruby.text;
  return Array.from(ruby.text, (ch, index) => <span key={index}>{ch}</span>);
}

/**
 * 注音 run 的落版：引擎在 run 开头换行时，换行放到注音盒外面（盒子在行内不能跨行，否则注音会定位到上一行行尾）。
 * 没有落版（浏览器断行）时原样返回。
 */
export function rubyRunLayouts(layouts: readonly LbCharLayout[] | null): {
  layouts: readonly LbCharLayout[] | null;
  breakBefore: boolean;
} {
  const first = layouts?.[0];
  if (!layouts || !first?.br) return { layouts, breakBefore: false };
  return { layouts: [{ ...first, br: false }, ...layouts.slice(1)], breakBefore: true };
}

type RunTextRender<E> = (
  run: DocxRun,
  text: string,
  layouts: readonly LbCharLayout[] | null,
  edges: E,
) => ReactNode;

/**
 * 给 run 文字渲染函数套上注音（DocxRunSpan 用）：普通 run 原样渲染；注音 run 先按 rubyRunLayouts 调整落版，
 * 再给被注字外包注音盒。注音逻辑都在这里，DocxRunSpan 只包一层。
 */
export function withRuby<E>(render: RunTextRender<E>): RunTextRender<E> {
  return (run, text, layouts, edges) => {
    if (!run.ruby) return render(run, text, layouts, edges);
    const adjusted = rubyRunLayouts(layouts);
    const content = render(run, text, adjusted.layouts, edges);
    return rubyNode(run, run.ruby, content, adjusted.breakBefore);
  };
}

/** 被注字（content）外包注音盒，注音字画在上方。breakBefore：先插一个引擎换行（见 rubyRunLayouts）。 */
export function rubyNode(
  run: DocxRun,
  ruby: DocxRunRuby,
  content: ReactNode,
  breakBefore: boolean,
): ReactNode {
  const box = (
    <span data-docx-ruby="" style={{ position: "relative" }}>
      {content}
      <span data-docx-ruby-text="" contentEditable={false} style={rubyTextStyle(run, ruby)}>
        {rubyLetters(ruby)}
      </span>
    </span>
  );
  if (!breakBefore) return box;
  return (
    <Fragment>
      <br data-docx-line-break="" />
      {box}
    </Fragment>
  );
}
