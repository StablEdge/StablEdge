/**
 * 段落 / run 渲染（纯函数，无 React 运行时；仅用 CSSProperties 类型）。
 *
 * 对齐 OfficeCLI RenderTextBody 的关键规则：
 *  - textBody → a:p[] → a:r[]，每个 a:p 独立成段，互不串扰行距。
 *  - 首段忽略 spcBef 顶部段前距（PowerPoint 行为）。
 *  - marL → 段落 padding-left；正 indent → 非项目符号段的首行缩进。
 *  - 项目符号段用独立 bullet span 承载悬挂缩进，不对整段套负 text-indent。
 *  - spcPct → line-height 百分比；spcPts → line-height 像素。
 *  - bullet 颜色优先 buClr，否则跟随首 run 颜色。
 */
import type { CSSProperties } from "react";
import {
  BULLET_CHAR,
  DEFAULT_RUN_SIZE_HPT,
  EMU_PER_POINT,
  FONT_WEIGHT_BOLD,
  FONT_WEIGHT_NORMAL,
  HPT_PER_POINT,
  PARAGRAPH_DEFAULT_LINE_HEIGHT,
  PERCENT_TO_RATIO,
  PPTX_ALIGN,
  type PptxAlign,
} from "../constants";
import { shadowToCss, type PptxTextWrap } from "../model/pptxOoxmlStyle";
import { cssFontFamily } from "../pptxStyleOptions";
import type { PptxParagraph, PptxRun } from "../model/pptxModel";

const CSS_TEXT_ALIGN: Record<PptxAlign, "left" | "center" | "right" | "justify"> = {
  [PPTX_ALIGN.LEFT]: "left",
  [PPTX_ALIGN.CENTER]: "center",
  [PPTX_ALIGN.RIGHT]: "right",
  [PPTX_ALIGN.JUSTIFY]: "justify",
};

export interface RenderedRun {
  id: string;
  text: string;
  style: CSSProperties;
}

export interface RenderedBullet {
  char: string;
  color: string;
  fontSizePx: number;
}

export interface RenderedParagraph {
  /** 应用到可编辑文本容器（run 的父节点）。 */
  textStyle: CSSProperties;
  /** 项目符号段的外层 flex 包裹样式；非项目符号段为 null。 */
  bulletWrapperStyle: CSSProperties | null;
  bullet: RenderedBullet | null;
  runs: RenderedRun[];
}

function fontPx(fontSizeHpt: number | null, scale: number): number {
  return ((fontSizeHpt ?? DEFAULT_RUN_SIZE_HPT) / HPT_PER_POINT) * scale * EMU_PER_POINT;
}

function ptToPx(pt: number, scale: number): number {
  return pt * scale * EMU_PER_POINT;
}

function runCss(
  run: PptxRun,
  scale: number,
  defaultColor: string,
  fontScale: number,
  wrap: PptxTextWrap,
): CSSProperties {
  return {
    fontFamily: cssFontFamily(run.style.fontFamily),
    fontSize: fontPx(run.style.fontSizeHpt, scale) * fontScale,
    fontWeight: run.style.bold ? FONT_WEIGHT_BOLD : FONT_WEIGHT_NORMAL,
    fontStyle: run.style.italic ? "italic" : "normal",
    textDecoration: run.style.underline ? "underline" : "none",
    color: run.style.colorHex ?? defaultColor,
    textShadow: shadowToCss(run.style.shadow, scale),
    // wrap=none：不自动换行，仅 a:br 的 "\n" 生效；square：自动换行。
    whiteSpace: wrap === "none" ? "pre" : "pre-wrap",
  };
}

/**
 * 行距换算：
 *  - lnSpc 百分比是相对"单倍行高"(≈1.2×字号)，故映射为无单位倍数 pct/100 * 1.2，
 *    避免直接用 CSS line-height:N% (相对 1.0×字号) 导致整体偏紧。
 *  - normAutofit 的 lnSpcReduction 进一步按比例缩减行距。
 */
function lineHeightOf(
  paragraph: PptxParagraph,
  scale: number,
  lineSpaceReduction: number,
): string | number {
  const reduceFactor = Math.max(0, 1 - lineSpaceReduction);
  if (paragraph.metrics.lineSpacingPct) {
    return (paragraph.metrics.lineSpacingPct / 100) * PARAGRAPH_DEFAULT_LINE_HEIGHT * reduceFactor;
  }
  if (paragraph.metrics.lineSpacingPt) {
    return `${ptToPx(paragraph.metrics.lineSpacingPt, scale) * reduceFactor}px`;
  }
  return PARAGRAPH_DEFAULT_LINE_HEIGHT * reduceFactor;
}

function spacingBeforePx(paragraph: PptxParagraph, leadFontPx: number, scale: number): number {
  if (paragraph.metrics.spaceBeforePct) {
    return (leadFontPx * paragraph.metrics.spaceBeforePct) / PERCENT_TO_RATIO;
  }
  return ptToPx(paragraph.metrics.spaceBeforePt ?? 0, scale);
}

function spacingAfterPx(paragraph: PptxParagraph, leadFontPx: number, scale: number): number {
  if (paragraph.metrics.spaceAfterPct) {
    return (leadFontPx * paragraph.metrics.spaceAfterPct) / PERCENT_TO_RATIO;
  }
  return ptToPx(paragraph.metrics.spaceAfterPt ?? 0, scale);
}

export interface RenderParagraphOptions {
  scale: number;
  defaultColor: string;
  isFirst: boolean;
  /** normAutofit 字号比例(0..1)，默认 1。 */
  fontScale?: number;
  /** normAutofit 行距缩减比例(0..1)，默认 0。 */
  lineSpaceReduction?: number;
  /** a:bodyPr/@wrap，默认 square（自动换行）。 */
  wrap?: PptxTextWrap;
}

/** 把一个段落解析为可直接绑定到 DOM 的渲染结构。 */
export function renderParagraph(
  paragraph: PptxParagraph,
  {
    scale,
    defaultColor,
    isFirst,
    fontScale = 1,
    lineSpaceReduction = 0,
    wrap = "square",
  }: RenderParagraphOptions,
): RenderedParagraph {
  const leadRun = paragraph.runs[0];
  const leadFontPx = fontPx(leadRun?.style.fontSizeHpt ?? null, scale) * fontScale;
  const marginTop = isFirst ? 0 : spacingBeforePx(paragraph, leadFontPx, scale);
  const marginBottom = spacingAfterPx(paragraph, leadFontPx, scale);
  const paddingLeft =
    paragraph.metrics.marginLeftEmu === null ? undefined : paragraph.metrics.marginLeftEmu * scale;
  const textAlign = CSS_TEXT_ALIGN[paragraph.align];
  const lineHeight = lineHeightOf(paragraph, scale, lineSpaceReduction);
  const runs = paragraph.runs.map((run) => ({
    id: run.id,
    text: run.text,
    style: runCss(run, scale, defaultColor, fontScale, wrap),
  }));

  if (paragraph.bullet) {
    const bulletColor = paragraph.bulletColorHex ?? leadRun?.style.colorHex ?? defaultColor;
    return {
      bulletWrapperStyle: { marginTop, marginBottom, paddingLeft, display: "flex", gap: 4 },
      textStyle: { flex: 1, textAlign, lineHeight, fontSize: leadFontPx },
      bullet: { char: BULLET_CHAR, color: bulletColor, fontSizePx: leadFontPx },
      runs,
    };
  }

  const textIndent =
    paragraph.metrics.indentEmu === null || paragraph.metrics.indentEmu < 0
      ? undefined
      : paragraph.metrics.indentEmu * scale;
  return {
    bulletWrapperStyle: null,
    textStyle: {
      marginTop,
      marginBottom,
      paddingLeft,
      textIndent,
      textAlign,
      lineHeight,
      fontSize: leadFontPx,
    },
    bullet: null,
    runs,
  };
}
