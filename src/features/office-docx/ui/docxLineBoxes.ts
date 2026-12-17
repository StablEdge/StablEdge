import { DOCX_RUBY_TEXT_SELECTOR } from "../constants";
import { baselineRaisePxOf, naturalLinePxOf } from "./docxBaselineShift";

/** 段落行盒（flow 坐标，未缩放 px）：分页时判断一行放不放得下本页。 */
export interface LineBox {
  top: number;
  bottom: number;
  /**
   * 只在字形矩形口径下有：文字相对 CSS 默认位置的基线上移（px，见 docxBaselineShift）。
   * 字形不在行盒正中时，两行的分界要从字形间隙的中点按它还原（lineCutBetween）。
   */
  raise?: number;
  /** 自然行盒口径（见 measureLineBoxes）：整段放不放得下也看末行的底（paragraphFitBottom）。 */
  natural?: boolean;
  /** 混排字号的段（runLineBoxes）：这一行行盒的顶，跨页时直接在这里切。 */
  boxTop?: number;
}

export interface LineBoxFrame {
  /** 段落行距（computed line-height，px）；"normal" 等取不到时 NaN。 */
  lineHeight: number;
  /** 段落内容区上 / 下沿（border-box 去掉上下 padding 与边框）。 */
  contentTop: number;
  contentBottom: number;
  /** 文字相对 CSS 默认位置的基线上移（px，见 docxBaselineShift）：行盒中线 = 字形中线 + 这个值。 */
  raise?: number;
}

/** 字形矩形按纵向重叠归并成行。 */
function mergeIntoLines(intervals: LineBox[]): LineBox[] {
  const sorted = [...intervals].sort((a, b) => a.top - b.top);
  const lines: LineBox[] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && it.top < last.bottom - 1) {
      if (it.bottom > last.bottom) last.bottom = it.bottom;
      if (it.top < last.top) last.top = it.top;
    } else {
      lines.push({ ...it });
    }
  }
  return lines;
}

/**
 * 字形矩形 → 行盒：Range.getClientRects 给的是字的内容区（ascent + descent），比行高矮；
 * 行盒 = 以字形中线为中心、上下各半个行高（半行距上下对称，与单元格行带 rowLineBands 同一做法），
 * 并限在段落内容区里。固定行距时 WPS 判断「这一行放不放得下本页」看的是整个行盒的底：
 * y17_page_fit（宋体 / 仿宋 × 10.5 / 16pt，A4 正文高 697.9pt）固定 28pt 续页放 24 行（25 × 28 = 700 超出）、
 * 固定 27.9pt 放 25 行、固定 30pt 首页标题行下放 22 行；按字形底判断会多放一行。
 * 单倍 / 1.5 倍（网格 31.2pt，16pt 字）首页标题行下 WPS 放 22 行（15.6 + 22 × 31.2 = 702 > 697.9），
 * 整行行盒会少放一行——所以只有固定行距用整行行盒，其余行距按自然行盒（见 measureLineBoxes）。
 * frame 为 null（非固定行距 / 引擎关闭）时只归并字形矩形。
 * 固定行距的文字按 WPS 的基线位置整体下移过（frame.raise < 0），字形中线不再是行盒中线，要先还原。
 *
 * 固定行距的段落每行一样高：内容区高度是行高的整数倍时直接等分（uniformLineBoxes），不靠字形矩形归并——
 * 字的内容区比行高还高（固定 20pt 里的 16pt 微软雅黑，内容区 21.1pt）或一行里两种字体的内容区中线不同时，
 * 相邻行的矩形会重叠、被归并成一行，整段变成不可拆，整段被挪到下一页（k_exact20_nogrid p38、
 * k_exact28_nogrid p13：WPS 在本页留 3 / 2 行）。不是整数倍（含行内图片等）时先归并字形矩形再逐行扩成行盒。
 */
export function lineBoxesFromRects(
  rects: readonly LineBox[],
  frame: LineBoxFrame | null,
): LineBox[] {
  const glyphs = rects.filter((r) => r.bottom - r.top > 0.5);
  if (!frame) return mergeIntoLines(glyphs);
  const uniform = glyphs.length > 0 ? uniformLineBoxes(frame) : null;
  if (uniform) return uniform;
  return mergeIntoLines(glyphs).map((r) => {
    const height = r.bottom - r.top;
    const half = Number.isFinite(frame.lineHeight)
      ? Math.max(frame.lineHeight, height) / 2
      : height / 2;
    const mid = (r.top + r.bottom) / 2 + (frame.raise ?? 0);
    return {
      top: Math.max(frame.contentTop, mid - half),
      bottom: Math.min(frame.contentBottom, mid + half),
    };
  });
}

/** 内容区高度是行高的整数倍（容差 1px，行数多时随行数放宽）时按行高等分；否则 null。 */
function uniformLineBoxes(frame: LineBoxFrame): LineBox[] | null {
  const { lineHeight, contentTop, contentBottom } = frame;
  if (!(lineHeight > 0)) return null;
  const height = contentBottom - contentTop;
  const count = Math.round(height / lineHeight);
  if (count < 1 || Math.abs(height - count * lineHeight) > Math.max(1, count * 0.05)) return null;
  return Array.from({ length: count }, (_, k) => ({
    top: contentTop + k * lineHeight,
    bottom: contentTop + (k + 1) * lineHeight,
  }));
}

/**
 * 相邻两行的分界（跨页拆段时的裁切位置）：两行间隙的中点。
 * 多倍行距等文字做过基线上移的段落（k_multi15_nogrid p14：续页首行基线 WPS 在页顶下 15.05pt），
 * 字形整体偏离行盒中线，分界跟着还原，否则续页首行会带着半截行距排在页顶。
 */
export function lineCutBetween(prev: LineBox, next: LineBox): number {
  return next.boxTop ?? (prev.bottom + next.top) / 2 + (next.raise ?? 0);
}

/**
 * 整段放不放得下本页：自然行盒口径下看末行自然行盒的底（多倍行距、行网格在基线下方多出来的部分不计，
 * 单行段落也一样）；其余口径照旧看段落盒底。
 */
export function paragraphFitBottom(
  lines: readonly LineBox[],
  unitBottom: number,
  borderBottomPx = 0,
): number {
  const last = lines[lines.length - 1];
  // 段末的下边框（space + 线高）接在末行的自然行盒下面一起算：行网格下整行盒加边框超出版心时
  // WPS 仍把这段留在本页（y43_pbdr_grid）。
  return last?.natural ? Math.min(unitBottom, last.bottom + borderBottomPx) : unitBottom;
}

/**
 * 放不放得下的容差（px）。自然行盒口径下 WPS 不留余量（y40：自然行盒底超出页底不到 0.1pt 的行也挪到下一页），
 * 只留浮点误差；其余口径用调用方原来的容差。
 */
export function fitSlack(lines: readonly LineBox[], fallback: number): number {
  return lines[0]?.natural ? 0.01 : fallback;
}

/** 字形矩形 → 自然行盒；比自然行高还高的行（行内图片）保留自身高度。 */
export function expandToNatural(line: LineBox, naturalPx: number): void {
  line.natural = true;
  if (naturalPx <= line.bottom - line.top) return;
  const mid = (line.top + line.bottom) / 2;
  line.top = mid - naturalPx / 2;
  line.bottom = mid + naturalPx / 2;
}

/**
 * 各行等高的段落，自然行盒直接按版式算：第 k 行的自然行盒中线 = 行盒中线 − 基线上移量（上移量就是按自然行盒
 * 在行里的位置定的，见 docxBaselineShift）。不用字形矩形定位：浏览器把基线取整到像素，字形矩形比版式位置
 * 偏上 0.3–0.5pt，y40 里会让每组有一档（0.5pt）多留一行。行数对不上（含图片、空行等）或自然行高比行高还高
 * （倍数 < 1）时返回 null，退回字形矩形。
 */
export function naturalLineBoxes(
  frame: LineBoxFrame,
  naturalPx: number,
  count: number,
): LineBox[] | null {
  const uniform = naturalPx <= frame.lineHeight + 0.5 ? uniformLineBoxes(frame) : null;
  if (!uniform || uniform.length !== count) return null;
  const raise = frame.raise ?? 0;
  return uniform.map((line) => {
    const mid = (line.top + line.bottom) / 2 - raise;
    const box: LineBox = { top: mid - naturalPx / 2, bottom: mid + naturalPx / 2, natural: true };
    if (raise) box.raise = raise;
    return box;
  });
}

/** 混排段里一个 run 在某一行上的行盒：内容区矩形中线、行高、自然行高、文字上移量（都是 px）。 */
export interface RunLineBox {
  mid: number;
  lineHeight: number;
  natural: number;
  raise: number;
}

/**
 * 混排字号的段（行高逐 run 给，见 docxRunLineHeights）：一行的自然行盒 / 行盒 = 这一行上各 run 的并集。
 * run 的行盒以它的内容区中线为中心、高为行高；自然行盒以文字中线（内容区中线 − 上移量）为中心、高为自然行高。
 * lines 是字形矩形归并出的行，就地改成自然行盒并记下行盒的顶；没有任何 run 落在上面的行不动。
 * y39（宋体 / 仿宋 × 10.5 / 16pt，段里混 18pt 字）：按字形底判断时 176 段里 26 段的跨页位置比 WPS 多留一行。
 */
export function runLineBoxes(lines: LineBox[], runs: readonly RunLineBox[]): void {
  // 归行按改之前的字形矩形：行一边改一边找会串行。
  const glyphs = lines.map((it) => ({ top: it.top, bottom: it.bottom }));
  const seen = new Set<LineBox>();
  for (const run of runs) {
    const textMid = run.mid - run.raise;
    const line =
      lines[glyphs.findIndex((it) => textMid >= it.top - 0.5 && textMid <= it.bottom + 0.5)];
    if (!line) continue;
    const fresh = !seen.has(line);
    seen.add(line);
    const top = textMid - run.natural / 2;
    const bottom = textMid + run.natural / 2;
    line.top = fresh ? top : Math.min(line.top, top);
    line.bottom = fresh ? bottom : Math.max(line.bottom, bottom);
    line.natural = true;
    if (run.lineHeight > 0) {
      const boxTop = run.mid - run.lineHeight / 2;
      line.boxTop = fresh || line.boxTop === undefined ? boxTop : Math.min(line.boxTop, boxTop);
    }
  }
}

const PX_PER_PT = 96 / 72;

/** 段落里带自然行高的 run 行盒元素（混排段才有）→ 逐行的 RunLineBox；行高读内联 line-height（pt）。 */
function runLineBoxesOf(el: HTMLElement, containerTop: number): RunLineBox[] {
  const out: RunLineBox[] = [];
  el.querySelectorAll<HTMLElement>("[data-docx-line-natural]").forEach((carrier) => {
    const natural = naturalLinePxOf(carrier);
    if (!natural) return;
    const raise = baselineRaisePxOf(carrier);
    const linePt = Number.parseFloat(carrier.style.lineHeight);
    const lineHeight = Number.isFinite(linePt) ? linePt * PX_PER_PT : 0;
    for (const rect of Array.from(carrier.getClientRects())) {
      if (rect.height <= 0.5 || rect.width <= 0) continue;
      out.push({ mid: (rect.top + rect.bottom) / 2 - containerTop, lineHeight, natural, raise });
    }
  });
  return out;
}

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function frameOf(el: HTMLElement, containerTop: number): LineBoxFrame {
  const style = getComputedStyle(el);
  const box = el.getBoundingClientRect();
  return {
    lineHeight: Number.parseFloat(style.lineHeight),
    contentTop: box.top - containerTop + px(style.borderTopWidth) + px(style.paddingTop),
    contentBottom:
      box.bottom - containerTop - px(style.borderBottomWidth) - px(style.paddingBottom),
    raise: baselineRaisePxOf(el),
  };
}

/**
 * 段落内容的字形矩形。注音字（docxRuby）绝对定位在被注字上方、不占行，它的矩形会被归并成单独一行：
 * 量的时候临时隐藏（绝对定位元素不影响其余内容的布局），量完立即恢复。没有注音的段不碰 DOM。
 */
function contentRects(el: HTMLElement, containerTop: number): LineBox[] {
  const rubies = Array.from(el.querySelectorAll<HTMLElement>(DOCX_RUBY_TEXT_SELECTOR));
  const previous = rubies.map((ruby) => ruby.style.display);
  rubies.forEach((ruby) => (ruby.style.display = "none"));
  try {
    const range = document.createRange();
    range.selectNodeContents(el);
    return Array.from(range.getClientRects()).map((r) => ({
      top: r.top - containerTop,
      bottom: r.bottom - containerTop,
    }));
  } finally {
    rubies.forEach((ruby, index) => (ruby.style.display = previous[index] ?? ""));
  }
}

/**
 * 用 Range.getClientRects 把段落内容归并成行（flow 坐标）。
 * - 引擎关闭：只用字形矩形（照旧）。
 * - 固定行距：整行行盒（lineBoxesFromRects）。
 * - 其余行距：自然行盒——高为段落的自然行高（data-docx-line-natural），位置按版式算（naturalLineBoxes），算不了时
 *   以字形中线为中心。WPS 判断一行放不放得下看的是它的底，倍数 / 网格 / 最小值多出来的行距不计。k_* 矩阵段内跨页处反推「基线以下计入量 d」
 *   （A4、下边距 72pt）：16pt 宋体（自然行盒基线下 4.6pt、字形 2.3pt）单倍无网格 d > 0.3、最小值 15pt d > 3.5、
 *   31.2pt 网格 d ≤ 5.7（整行行盒 9.8pt）；16pt 微软雅黑（自然 7.4pt、字形 4.2pt）网格下 d > 5.2、
 *   1.5 倍无网格 d ≤ 10.2（整行行盒 21.1pt），单倍无网格段首行 d > 5.1。按字形底会多放一行，按整行行盒会少放一行。
 *   y40（宋体 / 微软雅黑 × 10.5 / 14pt，单倍 / 1.5 倍 / 最小值 30pt、无网格与 15.6pt 行网格，占位段 0.5pt 一档）：
 *   20 组的 d 区间（宽 0.5pt）里 19 组含自然行盒底（宋体 0.291em、微软雅黑 0.462em），另 1 组（宋体 14pt 单倍无网格
 *   d ≤ 4.00，自然 4.07）差 0.07pt，在基线量测的 0.12pt 量化误差内；字形底与整行行盒底（与自然行盒底不同时）都在区间外。
 *   混排字号的段按 run 取并集（runLineBoxes）；字号未知的段仍按字形矩形。
 */
export function measureLineBoxes(
  el: HTMLElement,
  containerTop: number,
  engine: boolean,
  exact: boolean,
): LineBox[] {
  const rects = contentRects(el, containerTop);
  if (!engine || !exact) {
    const lines = lineBoxesFromRects(rects, null);
    const natural = engine ? naturalLinePxOf(el) : 0;
    const placed = natural
      ? naturalLineBoxes(frameOf(el, containerTop), natural, lines.length)
      : null;
    if (placed) return placed;
    const runs = engine && !natural ? runLineBoxesOf(el, containerTop) : [];
    if (runs.length > 0) {
      runLineBoxes(lines, runs);
      return lines;
    }
    const raise = baselineRaisePxOf(el);
    for (const line of lines) {
      if (natural) expandToNatural(line, natural);
      if (raise) line.raise = raise;
    }
    return lines;
  }
  return lineBoxesFromRects(rects, frameOf(el, containerTop));
}
