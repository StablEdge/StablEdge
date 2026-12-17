import {
  LB_COMPAT14_LINE_CAP_EM,
  LB_COMPAT_JUSTIFIED_ONLY,
  LB_EPS_PX,
  LB_LATIN_GLUE_SHRINK,
  LB_PUNCT_CAP_EM,
  LB_SPACE_SHRINK_COST,
  LB_SPACE_SHRINK_RATIO,
  LB_SPACE_SHRINK_WORD_RATIO,
  LB_SQUEEZE_GLUE_RATIO,
  LB_SQUEEZE_RATIO,
} from "./constants";
import {
  canBreakBefore,
  isAscii,
  isAsciiHangPunct,
  isHangPunct,
  isLineEndSpace,
  isOpenPunct,
  isTab,
} from "./chars";
import type { LbItem } from "./lineItems";

/** 段落级断行开关（来自段落属性与文档设置）。 */
export interface LbBreakFlags {
  /** overflowPunct：行尾标点可悬挂进页边距。 */
  overflow: boolean;
  /** 行尾半角标点能否超出版心：只看段落 overflowPunct，不看文档的 useAltKinsoku（y27）。缺省 false。 */
  asciiOverflow?: boolean;
  /** kinsoku：按禁则表断行。 */
  kinsoku: boolean;
  /** characterSpacingControl = compressPunctuation*。 */
  compress: boolean;
  /** jc = both / distribute。 */
  justified: boolean;
  /** settings.xml compatibilityMode。 */
  compat: number;
  /** 段落字号（px，第一个有字 run）：挤压容量的单位。 */
  sizePx: number;
  /**
   * 一行里没有断行机会时整词留在本行、不从词中间断开（自动调整列宽的表格，y5：WPS 撑宽列、长词不断）。
   * 缺省 false：正文与固定列宽表格逐字断开。
   */
  keepWords?: boolean;
}

/** 悬挂 / 行尾压缩 / 行内挤压是否生效：compat ≥ 15 只在两端对齐段落，compat ≤ 14 不看对齐（r1）。 */
export function punctuationActive(flags: LbBreakFlags): boolean {
  return flags.compat < LB_COMPAT_JUSTIFIED_ONLY || flags.justified;
}

/**
 * compat ≤ 14 时“放不下的字”本身的情况（r13）：head = 只排到这个字（不含因禁则连带的后继）时的缺口；
 * forced = 它前面是开括号 / 开引号（推走要连带前字），或紧跟在空格后面（y30）：这两种不受每行 0.5em 的限制。
 * glue / glueEm = 本行可压的中西文间距总宽（px / em），缺省 0。
 */
export interface LbSqueezeHead {
  head: number;
  forced: boolean;
  glue?: number;
  glueEm?: number;
}

/**
 * 挤压容量：compat ≤ 14 每行总量 0.5em（r6 / r8）；放不下的字前面是开引号时不受这条限制，
 * 只要每个标点 ≤ 0.5em（r13：“+汉字 推走单元，缺口 ≤ 0.5em·(k+1) 且排到“为止的缺口 ≤ 0.5em）。
 * compat ≥ 15 每个标点 ≤ 0.5em 且 d·N ≤ 34·k·L（N = 推走时本行字数，中西文间距每 em 折合 29.5 字；
 * L = 推走时行末余量；r5–r7 / r15 / r17 拟合，r13 “+汉字 单元同样成立）。
 * 中西文间距（y38）：compat ≤ 14 每处可压一半，与标点合计、仍受每行 0.5em 限制；compat ≥ 15 只在行内没有可挤
 * 标点时压，d ≤ 间距可压量且 d·N ≤ 20.5·间距 em·L（有标点时照 r15 不压）。
 */
export function squeezeAllowed(
  flags: LbBreakFlags,
  deficit: number,
  leftover: number,
  chars: number,
  k: number,
  tail: LbSqueezeHead = { head: deficit, forced: false },
): boolean {
  const room = LB_PUNCT_CAP_EM * flags.sizePx * k;
  const glueRoom = LB_LATIN_GLUE_SHRINK * (tail.glue ?? 0);
  if (flags.compat < LB_COMPAT_JUSTIFIED_ONLY) {
    if (tail.forced) return k > 0 && deficit <= room + LB_EPS_PX;
    if (deficit > room + glueRoom + LB_EPS_PX) return false;
    return tail.head <= LB_COMPAT14_LINE_CAP_EM * flags.sizePx + LB_EPS_PX;
  }
  const ratio = k > 0 ? k * LB_SQUEEZE_RATIO : LB_SQUEEZE_GLUE_RATIO * (tail.glueEm ?? 0);
  const cap = k > 0 ? room : glueRoom;
  return deficit <= cap + LB_EPS_PX && deficit * chars <= ratio * leftover + LB_EPS_PX;
}

/** 行尾这个字能否悬挂进页边距：全角标点看 overflowPunct 与 run 的东亚语言（r11）；半角标点只看 overflowPunct（y26 / y27）。 */
export function canHang(item: LbItem, flags: LbBreakFlags): boolean {
  if (isAsciiHangPunct(item.ch)) return flags.asciiOverflow === true;
  return flags.overflow && !item.noHang && isHangPunct(item.ch);
}

/**
 * items[x] 在本行（行首 = start）里最多能挤掉多少。行首的开括号 / 书名号不能挤（y31：compat 14 / 15 × 宋体 12pt /
 * 黑体 16pt × 段首 / 段首缩进 / 续行，行内没有别的标点时缺 0.2em 也推走，有一个逗号时上限仍是 0.5em）。
 */
export function squeezeCap(items: readonly LbItem[], x: number, start: number): number {
  const item = items[x]!;
  return x === start && isOpenPunct(item.ch) ? 0 : item.cap;
}

export function sumWidth(items: readonly LbItem[], from: number, to: number): number {
  let total = 0;
  for (let i = from; i < to; i += 1) total += items[i]!.width;
  return total;
}

/** 半角空格：两端对齐行里可压缩的西文词间距（y18 / y19）。 */
export function isShrinkSpace(ch: string): boolean {
  return ch === " ";
}

/**
 * 本行放不下 items[i] 所在的西文词（ASCII，前面是半角空格或带中西文间距的字）时：两端对齐、compat ≥ 15 下
 * 压缩本行的半角空格（≤ 1/4 空格宽，y18 / y19）、可挤标点（各自 cap，y20）与中西文间距（≤ 一半，y20），
 * 缺口不超过三者之和、且每个空格的压缩量不超过推走后每个空格拉伸量的一半，就把整词拉进本行，返回下一个断行点；
 * 不行返回 null。
 */
export function shrinkLatinWord(
  items: readonly LbItem[],
  chars: readonly string[],
  ctx: { i: number; start: number; used: number; avail: number; lastBreak: number | null },
  flags: LbBreakFlags,
): number | null {
  const { i, start, used, avail, lastBreak } = ctx;
  // 只在实测过的条件下做：两端对齐、compat ≥ 15、compressPunctuation（y18–y20 均是）。
  if (!flags.justified || !flags.compress || flags.compat < LB_COMPAT_JUSTIFIED_ONLY) return null;
  if (lastBreak === null || lastBreak <= start) return null;
  const before = lastBreak - 1;
  if (!isShrinkSpace(chars[before]!) && items[before]!.auto <= 0) return null;
  let j = i + 1;
  while (j < items.length && !canBreakBefore(chars, j, flags.kinsoku)) j += 1;
  // 词后的空格是行尾空格，不占行宽。
  let end = j;
  while (end - 1 > i && isLineEndSpace(chars[end - 1]!)) end -= 1;
  for (let x = lastBreak; x < end; x += 1) if (!isAscii(chars[x]!) || isTab(chars[x]!)) return null;
  const tail = items[end - 1]!.auto;
  const deficit = used + sumWidth(items, i, end) - tail - avail;
  const word = sumWidth(items, lastBreak, end) - tail;
  let room = 0;
  for (let x = start; x < end; x += 1) {
    const item = items[x]!;
    if (isShrinkSpace(item.ch)) room += LB_SPACE_SHRINK_RATIO * item.width;
    room += squeezeCap(items, x, start);
    if (x < end - 1) room += LB_LATIN_GLUE_SHRINK * item.auto;
  }
  if (deficit > room + LB_EPS_PX) return null;
  // 推走后本行（到词前的空格为止）的余量由行内空格拉伸，拉回后缺口由行内空格（多一个词前空格）压缩。
  let pushedEnd = lastBreak;
  while (pushedEnd - 1 > start && isLineEndSpace(chars[pushedEnd - 1]!)) pushedEnd -= 1;
  let gaps = 0;
  for (let x = start; x < pushedEnd; x += 1) if (isShrinkSpace(chars[x]!)) gaps += 1;
  let spaces = gaps;
  for (let x = pushedEnd; x < end; x += 1) if (isShrinkSpace(chars[x]!)) spaces += 1;
  if (gaps === 0) return deficit <= LB_SPACE_SHRINK_WORD_RATIO * word + LB_EPS_PX ? j : null;
  const leftover = avail - sumWidth(items, start, pushedEnd) + items[pushedEnd - 1]!.auto;
  return deficit * gaps * LB_SPACE_SHRINK_COST <= leftover * spaces + LB_EPS_PX ? j : null;
}
