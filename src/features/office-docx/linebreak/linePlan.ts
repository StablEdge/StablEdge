import { isLineEndSpace, isNewline, isTab } from "./chars";
import { LB_EPS_PX, LB_SPACE_SHRINK_RATIO } from "./constants";
import {
  canHang,
  isShrinkSpace,
  punctuationActive,
  squeezeCap,
  type LbBreakFlags,
} from "./lineSqueeze";
import type { LbItem } from "./lineItems";

/**
 * 一行的落版方案：每个字最终步进相对浏览器步进的增量（用 letter-spacing 实现），以及悬挂的行尾标点
 * （用负 margin 让它不占行宽、画进页边距）。只用宽度手段，不改文字、不插字符。
 */
export interface LbLinePlan {
  start: number;
  end: number;
  /** extras[i - start]：items[i] 最终步进 − 浏览器步进（px）。 */
  extras: number[];
  /** 悬挂的行尾标点下标；没有为 null。 */
  hang: number | null;
  /** 本行可用宽度与排好后的内容宽度（不含悬挂标点与行尾空格），供自检。 */
  avail: number;
  width: number;
}

export interface LbPlanOptions {
  /** jc = distribute：末行也撑满。 */
  distribute: boolean;
  /**
   * w:wordWrap=0：段末行的行尾空格占行宽（最多占满本行剩下的空），右对齐 / 居中跟着左移。
   * WPS 实测 h3_trailing_space：宋体 / Times × 右对齐 / 居中都是如此；没写 wordWrap 的段空格不占宽。
   */
  keepEndSpaces?: boolean;
}

function lastVisible(items: readonly LbItem[], start: number, end: number): number {
  let last = end - 1;
  while (last > start && (isLineEndSpace(items[last]!.ch) || isNewline(items[last]!.ch))) last -= 1;
  return last;
}

/** 两端对齐只撑最后一个制表符之后的字：制表位不动（y15 both-wrap）。 */
function stretchFrom(items: readonly LbItem[], start: number, last: number): number {
  for (let i = last; i >= start; i -= 1) if (isTab(items[i]!.ch)) return i + 1;
  return start;
}

function shrink(
  items: readonly LbItem[],
  widths: number[],
  from: number,
  to: number,
  reduce: number,
) {
  const squeezable: number[] = [];
  // 行首的开括号不挤（y31），与断行器数可挤标点的口径一致。
  for (let i = from; i <= to; i += 1) if (squeezeCap(items, i, from) > 0) squeezable.push(i);
  // 挤压量平均分给本行所有可挤标点（r5 PDF 逐字步进实测）；中西文间距保持全宽（r15 PDF）。
  let rest = reduce;
  for (const i of squeezable) {
    const cut = Math.min(items[i]!.cap, reduce / squeezable.length);
    widths[i]! -= cut;
    rest -= cut;
  }
  // 西文词拉回本行（y19 PDF：只压半角空格、各空格均分）；断行器保证缺口不超过空格可压量。
  if (rest <= LB_EPS_PX) return;
  let spaceTotal = 0;
  for (let i = from; i < to; i += 1) if (isShrinkSpace(items[i]!.ch)) spaceTotal += widths[i]!;
  if (spaceTotal > 0) {
    const fromSpaces = Math.min(rest, LB_SPACE_SHRINK_RATIO * spaceTotal);
    for (let i = from; i < to; i += 1) {
      if (isShrinkSpace(items[i]!.ch)) widths[i]! -= (widths[i]! * fromSpaces) / spaceTotal;
    }
    rest -= fromSpaces;
  }
  // 余下的（如浏览器字宽误差）才从中西文间距里扣，保证 DOM 不折行。
  if (rest <= LB_EPS_PX) return;
  let glue = 0;
  for (let i = from; i < to; i += 1) glue += items[i]!.auto;
  if (glue <= 0) return;
  const fromGlue = Math.min(rest, glue);
  for (let i = from; i < to; i += 1) widths[i]! -= (items[i]!.auto * fromGlue) / glue;
}

function stretch(widths: number[], from: number, last: number, slack: number) {
  const gaps = last - from;
  if (gaps <= 0) return;
  for (let i = from; i < last; i += 1) widths[i]! += slack / gaps;
}

/** 按断点给每行出落版方案。行尾空格压成 0 宽（Word 行尾空格不占行宽、不参与对齐）。 */
export function planLines(
  items: readonly LbItem[],
  starts: readonly number[],
  lineWidths: readonly number[],
  flags: LbBreakFlags,
  options: LbPlanOptions,
): LbLinePlan[] {
  const active = punctuationActive(flags);
  const widths = items.map((item) => item.width);
  const plans: LbLinePlan[] = [];
  starts.forEach((start, index) => {
    const end = starts[index + 1] ?? items.length;
    const avail = lineWidths[Math.min(index, lineWidths.length - 1)] ?? 0;
    const last = lastVisible(items, start, end);
    widths[last]! -= items[last]!.auto;
    let content = 0;
    for (let i = start; i <= last; i += 1) content += widths[i]!;
    let hang: number | null = null;
    if (active && last > start && canHang(items[last]!, flags) && content > avail + LB_EPS_PX) {
      hang = last;
      content -= widths[last]!;
    }
    const visibleEnd = hang === null ? last : last - 1;
    // 以文字换行结束的行不撑满（y16 both-short / both-wrap）。
    const broken = isNewline(items[end - 1]!.ch);
    if (content > avail + LB_EPS_PX) {
      shrink(items, widths, start, visibleEnd, content - avail);
    } else if (flags.justified && !broken && (index < starts.length - 1 || options.distribute)) {
      stretch(widths, stretchFrom(items, start, visibleEnd), visibleEnd, avail - content);
    }
    let width = 0;
    for (let i = start; i <= visibleEnd; i += 1) width += widths[i]!;
    const lastLine = index === starts.length - 1;
    let room =
      options.keepEndSpaces && lastLine && !flags.justified ? Math.max(0, avail - width) : 0;
    for (let i = last + 1; i < end; i += 1) {
      const keep = isLineEndSpace(items[i]!.ch) ? Math.min(widths[i]!, room) : 0;
      room -= keep;
      widths[i] = keep;
    }
    const extras: number[] = [];
    for (let i = start; i < end; i += 1) extras.push(widths[i]! - items[i]!.dom);
    plans.push({ start, end, extras, hang, avail, width });
  });
  return plans;
}
