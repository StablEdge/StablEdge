import type { CSSProperties } from "react";

import { docxFontEpoch } from "../linebreak/fontEpoch";
import { cssFontFamily } from "./docxFontStack";
import { gridActiveFor, naturalLineOf, snapUpToGrid, type DocxGridSpec } from "./docxLayout";

const EXACT_RULE = "exact";
const AT_LEAST_RULE = "atLeast";
/** 固定值行距：基线在行顶下 0.8 × 行距处。 */
const EXACT_BASELINE_RATIO = 0.8;
/** 小于这个量（pt）的偏移不处理：保持 DOM 与改前一致。 */
const MIN_RAISE_PT = 0.05;
const PX_PER_PT = 96 / 72;
const PROBE_PX = 100;

interface LineSpacingSource {
  lineTwips?: number | null;
  lineRule?: string | null;
  snapToGrid?: boolean | null;
}

interface PrimaryFont {
  fontFamily: string | null | undefined;
  latinFontFamily: string | null | undefined;
  sizeHalfPt: number | null | undefined;
}

/** 浏览器给这款字体的内容区：基线以上 / 以下各多少（每 em）。 */
export interface DocxFontContentMetrics {
  ascent: number;
  descent: number;
}

const contentMetricsCache = new Map<string, DocxFontContentMetrics | null>();

/**
 * 字体内容区的上伸 / 下伸（每 em），取浏览器实际用的那套度量。
 * DOM 实测（内容区矩形 + 一个落在基线上的零尺寸 inline-block）；没有布局环境或量不到时 null。
 * 网页字体加载完成后度量会变，缓存键带 fontEpoch。
 */
export function fontContentMetrics(
  fontFamily: string | null | undefined,
): DocxFontContentMetrics | null {
  const css = cssFontFamily(fontFamily);
  if (!css || typeof document === "undefined") return null;
  const key = `${docxFontEpoch()}|${css}`;
  const cached = contentMetricsCache.get(key);
  if (cached !== undefined) return cached;
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;left:-100000px;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;line-height:normal";
  probe.style.fontFamily = css;
  probe.style.fontSize = `${PROBE_PX}px`;
  const text = document.createElement("span");
  text.textContent = "字Ag";
  const mark = document.createElement("span");
  mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
  probe.append(text, mark);
  document.body.appendChild(probe);
  const area = text.getBoundingClientRect();
  const baseline = mark.getBoundingClientRect().bottom;
  probe.remove();
  const metrics =
    area.height > 0
      ? { ascent: (baseline - area.top) / PROBE_PX, descent: (area.bottom - baseline) / PROBE_PX }
      : null;
  contentMetricsCache.set(key, metrics);
  return metrics;
}

/**
 * 字体内容区中线到基线的距离（每 em）：(ascent − descent) / 2。
 * CSS 把行高超出内容区的部分上下各分一半，所以基线在行顶下「行高 / 2 + 这个值 × 字号」处。
 * 没有布局环境或量不到时 null。
 */
export function fontCenterBias(fontFamily: string | null | undefined): number | null {
  const metrics = fontContentMetrics(fontFamily);
  return metrics ? (metrics.ascent - metrics.descent) / 2 : null;
}

/**
 * 段落文字要比 CSS 默认位置上移多少 pt（负数 = 下移）。
 * CSS 的行盒把「行高 − 字的内容区」上下各分一半；WPS 一行里多出来的高度放哪边取决于行距类型
 * （k_* 矩阵与 y17 / y27 / y39：宋体 / 仿宋 / 微软雅黑 / Times New Roman × 10.5 / 12 / 16pt，正文段与单元格段相同）：
 * - 单倍、对齐行网格的段：上下各一半（基线 = 行顶 + 自然基线 + 多出部分的一半）——与 CSS 相同，返回 0；
 * - 多倍行距、不对齐网格：多出的全在基线下方（1.5 倍 10.5pt 宋体：行高 20.4pt，基线仍在行顶下 10.5pt）；
 * - 最小值生效（大于自然行高和网格取整后的行高）：多出的全在上方（最小值 15pt：基线在行顶下 11.93pt）；
 * - 固定值：基线在行顶下 0.8 × 行距处，与字体字号无关（12 / 20 / 27.9 / 28 / 30pt 得 9.65 / 16.0 / 22.3 / 22.4 / 24.05pt）。
 * 字号未知、固定值量不到字体度量时返回 0（照旧）。
 */
export function paragraphBaselineRaisePt(
  spacing: LineSpacingSource,
  primary: PrimaryFont,
  text: string,
  grid: DocxGridSpec | null | undefined,
): number {
  const { lineTwips, lineRule } = spacing;
  if (!lineTwips || !primary.sizeHalfPt) return 0;
  const sizePt = primary.sizeHalfPt / 2;
  let raise: number;
  if (lineRule === EXACT_RULE) {
    const bias = fontCenterBias(primary.fontFamily);
    if (bias == null) return 0;
    const linePt = lineTwips / 20;
    raise = linePt / 2 + bias * sizePt - EXACT_BASELINE_RATIO * linePt;
  } else {
    const gridPt = gridActiveFor(grid, spacing.snapToGrid);
    const atLeast = lineRule === AT_LEAST_RULE;
    const multiple = lineTwips / 240;
    if (!atLeast && (gridPt || multiple <= 1)) return 0;
    const { naturalPt } = naturalLineOf(
      primary.fontFamily,
      primary.sizeHalfPt,
      text,
      primary.latinFontFamily,
    );
    if (naturalPt == null) return 0;
    if (atLeast) {
      const linePt = lineTwips / 20;
      const floor = gridPt ? snapUpToGrid(naturalPt, gridPt) : naturalPt;
      raise = linePt > floor ? -(linePt - naturalPt) / 2 : 0;
    } else {
      raise = (naturalPt * (multiple - 1)) / 2;
    }
  }
  return Math.abs(raise) < MIN_RAISE_PT ? 0 : Math.round(raise * 100) / 100;
}

/**
 * 上移量落到行内元素上的样式：元素自己不参与行高（line-height: 0，行盒由段落的行高撑出），
 * 只把基线相对段落基线上移。0 时返回 undefined。
 */
export function baselineRaiseStyle(raisePt: number): CSSProperties | undefined {
  return raisePt ? { verticalAlign: `${raisePt}pt`, lineHeight: 0 } : undefined;
}

/** 上移量（未缩放 px）写到段落元素上，分页量行盒时用它把字形矩形还原到行盒里的位置。 */
export function baselineRaiseAttr(raisePt: number): string | undefined {
  return raisePt ? String(Math.round(raisePt * PX_PER_PT * 100) / 100) : undefined;
}

/** 读段落元素（或其后代所在段落）的上移量（px）；没有时 0。 */
export function baselineRaisePxOf(el: HTMLElement | null | undefined): number {
  const value = el?.dataset.docxLineRaise;
  return value ? Number.parseFloat(value) || 0 : 0;
}

/**
 * 段落的自然行高（单倍、不吸附网格的行高，未缩放 px）写到段落元素上，分页用（见 docxLineBoxes
 * measureLineBoxes）：非固定行距的行放不放得下本页，WPS 看的是「自然行盒」的底，不是整个行盒。
 * 固定行距按整行行盒判断，不写；字号未知时也不写（照旧按字形矩形）。
 */
export function naturalLineAttr(
  spacing: LineSpacingSource,
  primary: PrimaryFont,
  text: string,
): string | undefined {
  if (spacing.lineTwips && spacing.lineRule === EXACT_RULE) return undefined;
  const { naturalPt } = naturalLineOf(
    primary.fontFamily,
    primary.sizeHalfPt,
    text,
    primary.latinFontFamily,
  );
  return naturalPt ? String(Math.round(naturalPt * PX_PER_PT * 100) / 100) : undefined;
}

/** 读段落元素上的自然行高（px）；没有时 0。 */
export function naturalLinePxOf(el: HTMLElement): number {
  const value = el.dataset.docxLineNatural;
  return value ? Number.parseFloat(value) || 0 : 0;
}
