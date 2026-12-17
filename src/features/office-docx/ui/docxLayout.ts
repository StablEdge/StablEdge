import type { CSSProperties } from "react";
import type { DocxFontMetrics, DocxPage } from "../../../generated/commands";
import { CSS_PX_PER_INCH, TWIPS_PER_INCH } from "../constants";

/**
 * DOCX 版式计算：行高（按系统字体真实度量 + Word/WPS 的 GDI 规则）、
 * 缩进（含字符单位/悬挂）、以及“真实 DOM 测量 + 按行跨页拆分”的分页器。
 * 所有参数都来自文档自身的 OOXML 属性与系统字体文件，无硬编码版式假设。
 */

export function twipsToPx(twips: number): number {
  return (twips / TWIPS_PER_INCH) * CSS_PX_PER_INCH;
}

/** 页面与内容区的几何（未缩放 px）。 */
export function docxPageGeometry(page: DocxPage) {
  const pageWidth = twipsToPx(page.widthTwips);
  const pageHeight = twipsToPx(page.heightTwips);
  const paddingTop = twipsToPx(page.margin.topTwips);
  const paddingRight = twipsToPx(page.margin.rightTwips);
  const paddingBottom = twipsToPx(page.margin.bottomTwips);
  const paddingLeft = twipsToPx(page.margin.leftTwips);
  return {
    pageWidth,
    pageHeight,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    contentWidth: pageWidth - paddingLeft - paddingRight,
    contentHeight: pageHeight - paddingTop - paddingBottom,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// 字体度量与自然行高
// ────────────────────────────────────────────────────────────────────────────

/**
 * Word/WPS 对东亚文字的行距系数：单倍行距 = 字号 × (winAscent+winDescent)/em × 1.3。
 * 这是 Word 排版引擎对 CJK 文本的通用规则（非特定文档），已用 WPS COM 逐段坐标
 * 对三份不同来源的文档实测验证（宋体 12pt 1.5 倍=23.4pt、微软雅黑 11pt 1.5 倍=28.3pt 等）。
 */
const EAST_ASIAN_LINE_FACTOR = 1.3;

/** 东亚字符（含 CJK 统一表意、全角标点/符号、制表符号 ━ 等 Word 按东亚行距处理的区段）。 */
export const EAST_ASIAN_CHAR_RE = /[\u2460-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

const fontMetricsRegistry = new Map<string, DocxFontMetrics>();

/** 注册文档下发的系统字体度量（inspect 结果附带；键为文档里出现的字体名）。 */
export function registerDocxFontMetrics(
  metrics: Partial<Record<string, DocxFontMetrics>> | null | undefined,
): void {
  if (!metrics) return;
  for (const [name, metric] of Object.entries(metrics)) {
    if (metric) fontMetricsRegistry.set(name.toLowerCase(), metric);
  }
}

function metricsOf(fontFamily: string | null | undefined): DocxFontMetrics | undefined {
  if (!fontFamily) return undefined;
  return fontMetricsRegistry.get(fontFamily.toLowerCase());
}

/** 字体是否装有粗体字面（worker 下发）；未知（老 worker、未安装）为 null。 */
export function fontHasBoldFace(fontFamily: string | null | undefined): boolean | null {
  return metricsOf(fontFamily)?.hasBoldFace ?? null;
}

/** 字体的 unitsPerEm（worker 下发）；未知（老 worker、未安装）为 null。 */
export function fontUnitsPerEm(fontFamily: string | null | undefined): number | null {
  const upm = metricsOf(fontFamily)?.unitsPerEm;
  return upm && upm > 0 ? upm : null;
}

/** 字体的 GDI 上伸 / 下伸（winAscent / winDescent ÷ em）；度量未知时 null。 */
export function fontWinMetrics(
  fontFamily: string | null | undefined,
): { ascent: number; descent: number } | null {
  const metric = metricsOf(fontFamily);
  if (!metric || !(metric.unitsPerEm > 0)) return null;
  return {
    ascent: metric.winAscent / metric.unitsPerEm,
    descent: metric.winDescent / metric.unitsPerEm,
  };
}

/**
 * 一行文字的行高取哪个字体槽位：含任一东亚字符是东亚行（东亚槽位），其余都是西文行（西文槽位）——
 * 没有字的段（空段的段落标记、只有半角空格）也算西文行。
 * y46（西文槽位 Times New Roman / Calibri / Cambria × 东亚槽位 宋体 / 微软雅黑 × 10.5 / 14pt，单倍无网格）：
 * 空段和只有空格的段 48 组的行距都等于西文槽位字体的自然行高（12.08 / 12.82 / 12.31pt 等），与东亚槽位无关，
 * 段落标记写不写 w:hint="eastAsia" 也一样；三个槽位都是宋体 / 微软雅黑时（y45）仍是那款字体的 win × 1.3。
 */
export function isEastAsianLine(text: string): boolean {
  return EAST_ASIAN_CHAR_RE.test(text);
}

/**
 * 实测某字体的「单倍行高」比例（行高/字号）——仅在系统字体度量缺失时的回退路径。
 * 用 DOM 的 line-height: normal 实测行盒高度，包含字体 leading。
 */
const fontRatioCache = new Map<string, number>();
export function fontLineRatio(fontFamily: string | null | undefined): number {
  const key = fontFamily ?? "__default__";
  const cached = fontRatioCache.get(key);
  if (cached != null) return cached;
  let ratio = 1.2;
  if (typeof document !== "undefined") {
    const probe = document.createElement("div");
    probe.textContent = "字Ag";
    probe.style.position = "absolute";
    probe.style.left = "-100000px";
    probe.style.top = "0";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    probe.style.whiteSpace = "nowrap";
    probe.style.fontFamily = fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";
    probe.style.fontSize = "100px";
    probe.style.lineHeight = "normal";
    document.body.appendChild(probe);
    const measured = probe.getBoundingClientRect().height / 100;
    probe.remove();
    if (measured > 0) ratio = measured;
  }
  if (!(ratio >= 0.8 && ratio <= 2.5)) ratio = 1.2;
  fontRatioCache.set(key, ratio);
  return ratio;
}

/**
 * 单倍行高比例（行高/字号），与 Word/WPS 的 GDI 计算一致：
 * - 东亚行：(winAscent+winDescent) × 1.3 在字体设计单位上向下取整，再除以 em（不含外部行距 lineGap）。
 *   y41（宋体 / 仿宋 / 黑体 / 楷体 / 微软雅黑 / 等线 × 9–22pt 八档，每段 24 行取平均行距）：upm 256、A+D=256 的
 *   四款字体实测 332.00 单位（不取整是 332.8，每行高 0.3%，50 行累计差 1.7pt），微软雅黑 3513.07（不取整 3513.9）；
 *   取整后 48 组最大残差 0.0075pt。
 * - 西文行：(hheaAscent−hheaDescent+lineGap)/em（即 GDI tmHeight+tmExternalLeading）。
 * 字体度量缺失（未安装）时回退 DOM 实测 normal 行高。
 */
export function naturalLineRatio(
  fontFamily: string | null | undefined,
  eastAsian: boolean,
): number {
  const metric = metricsOf(fontFamily);
  if (metric && metric.unitsPerEm > 0) {
    if (eastAsian) {
      const units = (metric.winAscent + metric.winDescent) * EAST_ASIAN_LINE_FACTOR;
      return Math.floor(units + 1e-6) / metric.unitsPerEm;
    }
    return (metric.hheaAscent - metric.hheaDescent + metric.lineGap) / metric.unitsPerEm;
  }
  return fontLineRatio(fontFamily);
}

export interface DocxGridSpec {
  pitchTwips: number | null | undefined;
  /** w:docGrid/@w:type：仅 lines / linesAndChars 表示“指定行网格”，缺省=无网格。 */
  type: string | null | undefined;
  /** w:docGrid/@w:charSpace（字符网格每字增量，1/4096 磅）；字符单位缩进要加上它。 */
  charSpace?: number | null;
  /** 文档默认字号（半磅，docDefaults + Normal）：左右字符缩进的单位。 */
  defaultSizeHalfPt?: number | null;
}

/**
 * 页眉页脚用的网格：不对齐行网格、不加字符网格增量（WPS 实测 y47_hf_grid），只带文档默认字号——
 * 字符单位的左右缩进照样以它为单位（WPS 实测 h1 / h2：页脚里 leftChars=2280 按 10.5 磅算，不按本段字号）。
 */
export function headerFooterGridOf(defaultSizeHalfPt: number | null | undefined): DocxGridSpec {
  return {
    pitchTwips: null,
    type: null,
    charSpace: null,
    defaultSizeHalfPt: defaultSizeHalfPt ?? null,
  };
}

/** 段落生效的行网格间距（pt）；没有行网格或段落不对齐网格时 null。 */
export function gridActiveFor(
  grid: DocxGridSpec | null | undefined,
  snapToGrid: boolean | null | undefined,
): number | null {
  if (!grid?.pitchTwips) return null;
  if (grid.type !== "lines" && grid.type !== "linesAndChars") return null;
  if (snapToGrid === false) return null;
  return grid.pitchTwips / 20;
}

/** 浮点误差余量：行高恰好等于整数格时不多进一格。 */
const GRID_SNAP_EPSILON = 1e-6;

/**
 * 网格对齐：Word/WPS 把每行的行高向上取整到整数个网格行（对齐网格的段落），不留容差。
 * y42（宋体 / 微软雅黑 × 10.5 / 14pt，格距按 twip 扫）：自然行高 ÷ 格距 = 0.9978 占 1 格，
 * 1.0006 / 1.0013 / 1.0027 / 1.0031 … 1.0176 全部占 2 格。
 */
export function snapUpToGrid(linePt: number, gridPt: number): number {
  return Math.ceil(linePt / gridPt - GRID_SNAP_EPSILON) * gridPt;
}

/**
 * 单倍行高比例与自然行高（pt；字号未知时 null）。度量字体按行的文种取槽位，见 lineHeightValue。
 * lineHeightValue 与 docxBaselineShift 共用同一份。
 */
export function naturalLineOf(
  fontFamily: string | null | undefined,
  sizeHalfPt: number | null | undefined,
  text?: string | null,
  latinFontFamily?: string | null,
): { ratio: number; naturalPt: number | null } {
  const eastAsian = isEastAsianLine(text ?? "");
  const slotFont = eastAsian ? fontFamily : (latinFontFamily ?? fontFamily);
  // 缺字体、西文字由西文回退字体画时，有字的西文行按那款字体的度量（worker 下发 westernLineFont，
  // WPS 实测 bb3 / bb4 纯西文行 = Arial 行高）；空段仍按原度量（bb4 空段 = 宋体行高）。
  const western = eastAsian || !text?.trim() ? null : metricsOf(slotFont)?.westernLineFont;
  const metricFont = western && metricsOf(western) ? western : slotFont;
  // GDI 的 ×1.3 看字体是否东亚字体而不看文字：纯西文行落在宋体/微软雅黑上同样乘
  // （k_* 矩阵 WPS 实测 10.5/12/16pt 宋体、微软雅黑纯西文段均为 win×1.3）。
  const ratio = naturalLineRatio(
    metricFont,
    eastAsian || metricsOf(metricFont)?.hasCjkName === true,
  );
  return { ratio, naturalPt: sizeHalfPt ? (sizeHalfPt / 2) * ratio : null };
}

/**
 * 把 OOXML 行距转成 CSS line-height：
 * - exact：line/20 磅的绝对行高（网格不参与）。
 * - atLeast：max(指定值, 自然行高)；有网格时自然行高先按网格向上取整，指定值本身不吸附网格
 *   （y27：18 / 20 / 30 / 40pt × 宋体 / 微软雅黑 × 10.5 / 16pt、15.6pt 网格，正文段与单元格段相同——
 *   宋体 10.5pt 得 18 / 20 / 30 / 40pt，其余三组得 31.2 / 31.2 / 31.2 / 40pt）。
 * - auto/multiple/缺省：倍数(line/240，缺省 1) × 自然行高。
 *   自然行高按 Word/WPS 的 GDI 规则由系统字体度量计算（东亚行 ×1.3），
 *   经 WPS COM 逐段坐标实测校准（误差 <0.1pt）。
 * 网格（w:docGrid type=lines/linesAndChars）：单倍 = 网格 × ceil(自然行高 / 网格)；多倍 m > 1 =
 * 网格 × max(m, ceil(自然行高 / 网格))（k_multi15_lines p11–p13 实测：16pt 31.2pt、10.5 / 12pt
 * 23.4pt）；m < 1 仍按 m × 自然行高吸附。
 * 段落可用 snapToGrid=0 显式关闭。
 * 度量字体按行的文种取槽位：东亚行用东亚槽位字体（fontFamily），西文行和没有字的行用西文槽位字体
 * （latinFontFamily，缺省回落 fontFamily）——字体分槽继承后两者可以不同。
 * 西文行的度量字体若是东亚字体（hasCjkName），同样按东亚规则 win × 1.3。
 * extraPt：加在自然行高上的量（注音把这一行撑高的部分，见 docxRuby），再照常乘倍数 / 吸附网格。
 */
export function lineHeightValue(
  lineTwips: number | null | undefined,
  lineRule: string | null | undefined,
  fontFamily: string | null | undefined,
  sizeHalfPt: number | null | undefined,
  text?: string | null,
  grid?: DocxGridSpec | null,
  snapToGrid?: boolean | null,
  latinFontFamily?: string | null,
  extraPt = 0,
): CSSProperties["lineHeight"] {
  if (lineTwips && lineRule === "exact") return `${lineTwips / 20}pt`;
  const { ratio, naturalPt } = naturalLineOf(fontFamily, sizeHalfPt, text, latinFontFamily);
  const fontNaturalLinePt = naturalPt == null ? null : naturalPt + extraPt;
  const gridPt = gridActiveFor(grid, snapToGrid);
  if (lineTwips && lineRule === "atLeast") {
    const natural = fontNaturalLinePt ?? 0;
    return `${Math.max(lineTwips / 20, gridPt ? snapUpToGrid(natural, gridPt) : natural)}pt`;
  }
  const multiple = lineTwips ? lineTwips / 240 : 1;
  if (fontNaturalLinePt == null) {
    // 字号未知：退化为无单位倍数行高（继承字号），网格无从对齐。
    return ratio * multiple;
  }
  if (gridPt && multiple > 1) {
    return `${gridPt * Math.max(multiple, snapUpToGrid(fontNaturalLinePt, gridPt) / gridPt)}pt`;
  }
  const base = fontNaturalLinePt * multiple;
  return `${gridPt ? snapUpToGrid(base, gridPt) : base}pt`;
}
