import type { DocxParagraphStyle } from "../../../generated/commands";
import { CSS_PX_PER_INCH, TWIPS_PER_INCH } from "../constants";

/**
 * 段落缩进（含字符单位 / 悬挂）。规则来自 WPS 实测（自造样例 v1–v6：两种字体 × 三种本段字号 ×
 * 段落标记字号 × Normal / 段落样式字号 × 多节页边距 × 字符网格；全语料留出集 815/838 段命中，改前 713/838）：
 * - 字符值为 0 视同未写，回落同名 twips 值（`leftChars="0" left="840"` 按 840 twips）；
 * - 左 / 右缩进 1 字符 = 文档默认字号（docDefaults + Normal 样式）+ 字符网格增量，与本段字号、段落样式字号无关；
 * - 首行 / 悬挂 1 字符 = 本段字号（第一个有字 run）+ 字符网格增量；
 * - 写了 hangingChars：首行在 leftChars 处（没写 leftChars 时为 0，left twips 不计），续行再缩进悬挂量；
 *   只写 hanging twips 时按 Word 定义（续行在 left，首行 = left − hanging）；
 * - 字符网格增量 = charSpace / 4096 磅，只在 linesAndChars / snapToChars 网格且本段对齐网格时计入。
 * 例外：编号段 firstLineChars=0 不回落 twips（见 DocxIndentContext.numbered）。
 */

const CHARS_UNIT = 100;
const PX_PER_PT = CSS_PX_PER_INCH / 72;
const CHAR_SPACE_UNIT = 4096;
const CHAR_GRIDS = new Set(["linesAndChars", "snapToChars"]);

export interface DocxIndentContext {
  /** 文档默认字号（半磅，docDefaults + Normal 合并后），左右字符缩进的单位。 */
  defaultSizeHalfPt?: number | null;
  /** 本段字号（半磅，第一个有字 run），首行 / 悬挂字符缩进的单位。 */
  paragraphSizeHalfPt?: number | null;
  /** 节的 docGrid type 与 charSpace（1/4096 磅）。 */
  gridType?: string | null;
  gridCharSpace?: number | null;
  /**
   * 带编号的段落。编号级别的 w:ind 还没解析：它在合并顺序上高于段落样式，会替换样式里的首行缩进；
   * 所以编号段 firstLineChars=0 时不回落（多半来自样式的）firstLine twips，首行按 0（改前行为）。
   */
  numbered?: boolean;
}

/** 长度 = px + em（字号未知时字符单位退化为 em，随段落字号缩放）。 */
interface Length {
  px: number;
  em: number;
}

const ZERO: Length = { px: 0, em: 0 };
const add = (a: Length, b: Length): Length => ({ px: a.px + b.px, em: a.em + b.em });
const neg = (a: Length): Length => ({ px: -a.px, em: -a.em });

function css(length: Length): string {
  if (length.em === 0) return `${length.px}px`;
  if (length.px === 0) return `${length.em}em`;
  return `calc(${length.em}em + ${length.px}px)`;
}

const nonZero = (value: number | null | undefined) => (value ? value : null);

export function gridCharExtraPt(context: DocxIndentContext, snapToGrid?: boolean | null) {
  if (!context.gridType || !CHAR_GRIDS.has(context.gridType) || snapToGrid === false) return 0;
  return (context.gridCharSpace ?? 0) / CHAR_SPACE_UNIT;
}

function charsLength(
  chars: number,
  sizeHalfPt: number | null | undefined,
  extraPt: number,
): Length {
  const count = chars / CHARS_UNIT;
  if (sizeHalfPt == null) return { px: count * extraPt * PX_PER_PT, em: count };
  return { px: count * (sizeHalfPt / 2 + extraPt) * PX_PER_PT, em: 0 };
}

const twipsLength = (twips: number): Length => ({
  px: (twips / TWIPS_PER_INCH) * CSS_PX_PER_INCH,
  em: 0,
});

/** 段落第一个有字 run 的字号（半磅）；没有字时取第一个 run。 */
export function indentSizeOfRuns(
  runs: { text?: string | null; style: { sizeHalfPt?: number | null } }[],
): number | null {
  const run = runs.find((r) => r.text && r.style.sizeHalfPt != null) ?? runs[0];
  return run?.style.sizeHalfPt ?? null;
}

interface IndentLengths {
  left?: Length;
  right?: Length;
  first?: Length;
}

export function paragraphIndentCss(
  style: DocxParagraphStyle,
  context: DocxIndentContext = {},
): { marginLeft?: string; marginRight?: string; textIndent?: string; hanging?: string } {
  const { left, right, first } = indentLengths(style, context);
  return {
    marginLeft: left && css(left),
    marginRight: right && css(right),
    textIndent: first && css(first),
    // 悬挂缩进量（正的长度）：段落边框的左缘要让到伸出去的首行外面（docxParagraphBorders.ts）。
    hanging: first && (first.px < 0 || first.em < 0) ? css(neg(first)) : undefined,
  };
}

/** 同 paragraphIndentCss 的数值版（px）：em 部分按段落字号 emPx 换算，供断行引擎算每行可用宽度。 */
export function paragraphIndentPx(
  style: DocxParagraphStyle,
  context: DocxIndentContext,
  emPx: number,
): { left: number; right: number; first: number } {
  const { left, right, first } = indentLengths(style, context);
  const px = (length: Length | undefined) => (length ? length.px + length.em * emPx : 0);
  return { left: px(left), right: px(right), first: px(first) };
}

function indentLengths(style: DocxParagraphStyle, context: DocxIndentContext): IndentLengths {
  const extra = gridCharExtraPt(context, style.snapToGrid);
  const sideChars = (chars: number) => charsLength(chars, context.defaultSizeHalfPt, extra);
  const firstChars = (chars: number) => charsLength(chars, context.paragraphSizeHalfPt, extra);
  const side = (
    chars: number | null | undefined,
    twips: number | null | undefined,
  ): Length | undefined => {
    const c = nonZero(chars);
    if (c != null) return sideChars(c);
    if (twips != null) return twipsLength(twips);
    return chars === 0 ? ZERO : undefined;
  };

  const right = side(style.rightIndentChars, style.rightIndentTwips);
  const hangingChars = nonZero(style.hangingIndentChars);
  if (hangingChars != null) {
    const leftChars = nonZero(style.leftIndentChars);
    const base = leftChars != null ? sideChars(leftChars) : ZERO;
    const hang = firstChars(hangingChars);
    return { left: add(base, hang), right, first: neg(hang) };
  }
  const left = side(style.leftIndentChars, style.leftIndentTwips);
  let textIndent: Length | undefined;
  const firstLineChars = nonZero(style.firstLineIndentChars);
  if (style.hangingIndentTwips != null) textIndent = neg(twipsLength(style.hangingIndentTwips));
  else if (firstLineChars != null) textIndent = firstChars(firstLineChars);
  else if (context.numbered && style.firstLineIndentChars === 0) textIndent = ZERO;
  else if (style.firstLineIndentTwips != null) textIndent = twipsLength(style.firstLineIndentTwips);
  else if (style.firstLineIndentChars === 0) textIndent = ZERO;
  return { left, right, first: textIndent };
}
