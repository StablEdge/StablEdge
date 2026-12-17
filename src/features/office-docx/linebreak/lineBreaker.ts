import { LB_EPS_PX, LB_SQUEEZE_GLUE_WEIGHT } from "./constants";
import {
  canBreakBefore,
  followsLineEndForbidden,
  isAscii,
  isAsciiHangPunct,
  isHangPunct,
  isLineEndSpace,
  isNewline,
  isTab,
  registerGluedPositions,
} from "./chars";
import type { LbItem } from "./lineItems";
import {
  canHang,
  punctuationActive,
  shrinkLatinWord,
  squeezeAllowed,
  squeezeCap,
  sumWidth,
  type LbBreakFlags,
  type LbSqueezeHead,
} from "./lineSqueeze";

/** keepWords：从 i 往后找下一个断行机会（找不到 = 段末）。 */
function nextBreak(chars: readonly string[], i: number, kinsoku: boolean): number {
  let j = i + 1;
  while (j < chars.length && !canBreakBefore(chars, j, kinsoku)) j += 1;
  return j;
}

/** items[i] 留在行尾时下一行从哪里开始（跳过它后面的行尾空格）；它后面不能断行返回 null。 */
function breakAfter(chars: readonly string[], i: number, kinsoku: boolean): number | null {
  let j = i + 1;
  while (j < chars.length && isLineEndSpace(chars[j]!)) j += 1;
  return j >= chars.length || canBreakBefore(chars, j, kinsoku) ? j : null;
}

/** 从 end 往前去掉行尾空格（它们不占行宽），最少留到 min。 */
function trimSpaces(chars: readonly string[], end: number, min: number): number {
  let e = end;
  while (e > min && isLineEndSpace(chars[e - 1]!)) e -= 1;
  return e;
}

/** compat ≥ 15 判据里的 N：推走时本行字数 + 行内中西文间距折合的字数（行尾字的间距不占宽，不计）。 */
function squeezeChars(items: readonly LbItem[], start: number, pushed: number): number {
  let glueEm = 0;
  for (let x = start; x < pushed - 1; x += 1) glueEm += items[x]!.auto / items[x]!.size;
  return pushed - start + LB_SQUEEZE_GLUE_WEIGHT * glueEm;
}

/** 断行点：i 处能断就断在 i，否则退到本行最后一个可断点。 */
function breakPoint(
  chars: readonly string[],
  i: number,
  start: number,
  lastBreak: number | null,
  kinsoku: boolean,
) {
  if (canBreakBefore(chars, i, kinsoku)) return i;
  return lastBreak !== null && lastBreak > start ? lastBreak : i;
}

/** 本行放不下 items[i] 时：悬挂 / 行尾压缩 / 行内挤压把它（连同不可拆的后继）拉进本行，返回新的 i；不行返回 null。 */
function pullIn(
  items: readonly LbItem[],
  chars: readonly string[],
  ctx: { i: number; start: number; used: number; avail: number; lastBreak: number | null },
  flags: LbBreakFlags,
): number | null {
  const { i, start, used, avail, lastBreak } = ctx;
  const n = items.length;
  const item = items[i]!;
  // 标点后面是空格时下一行从空格之后开始（y26：西文行行尾的「” ’」在 zh-CN 下同样悬挂）。
  const next = i > start ? breakAfter(chars, i, flags.kinsoku) : null;
  if (next !== null && isHangPunct(item.ch)) {
    if (canHang(item, flags)) return next;
    if (flags.compress && used + item.width - item.cap <= avail + LB_EPS_PX) return next;
  }
  // 放不下的是半角标点、前面的都放下了：它整个超出版心留在本行（y26 / y27）。
  if (next !== null && isAsciiHangPunct(item.ch) && canHang(item, flags)) return next;
  if (!flags.compress) return null;
  let j = i + 1;
  while (j < n && !canBreakBefore(chars, j, flags.kinsoku)) j += 1;
  // 单元后面的空格是行尾空格，不占行宽（y30：「字 （」里「字」的缺口不含它后面的空格）。
  const end = trimSpaces(chars, j, i + 1);
  const last = items[end - 1]!;
  let total = used + sumWidth(items, i, end) - last.auto;
  const hangs = end - i > 1 && canHang(last, flags);
  if (hangs) total -= last.width;
  // 单元末尾留在行尾的标点（悬挂出去的那个除外）：推走时它们连同前一个字一起走，「放不下的字」是它们前面那个字，
  // 所以「缺口须小于首字宽」和 compat ≤ 14 的每行 0.5em 上限都按排到那个字为止的缺口算；总缺口仍须 ≤ 0.5em × 可挤
  // 标点数（含它们自己）。y24（一个标点：不悬挂的三种来源 × compat 12 / 14 / 15 × 行内 0–3 个可挤标点）、y37（两个
  // 连排「）、」「》。」× 悬挂 / 不悬挂 × compat 12 / 14 / 15 × 行内 0–4 个可挤标点）；均为宋体仿宋 × 10.5 / 16pt。
  let run = hangs ? end - 1 : end;
  let kept = 0;
  for (; run > i && isHangPunct(items[run - 1]!.ch); run -= 1) kept += items[run - 1]!.width;
  if (run > i + 1) kept = 0;
  let k = 0;
  // 悬挂出去的标点不在行内，不能再算可挤标点（与 planLines 落版一致；a1 p11「室，」WPS 推走「室」）。
  for (let x = start; x < (hangs ? end - 1 : end); x += 1) {
    if (squeezeCap(items, x, start) > 0) k += 1;
  }
  // 缺口按中西文间距全宽算；行内有可挤标点时间距不让出更多容量（r15：compat 14 / 15 × 数字 / 字母 × 宋体仿宋 ×
  // 10.5 / 16pt，放得进的缺口与没有间距时相同；w_57ba3755 p6「超过25字…副|标题」），没有标点时见 squeezeAllowed。
  const deficit = total - avail;
  // 开引号 / 开括号带来的推走单元（r13）：放不下的字前面是开引号（forced），或放不下的就是开引号、连带后一个字。
  const forced = followsLineEndForbidden(chars, i, flags.kinsoku);
  const opener = forced || followsLineEndForbidden(chars, i + 1, flags.kinsoku);
  // 放不下的字紧跟在空格后面（y30，compat 14 / 15 × 宋体 12pt / 黑体 16pt × 1–3 个空格、加宽空格 × 行内 1 / 3 / 5 个
  // 可挤标点 × 开括号 / 汉字）：空格照实宽计入缺口，但推走后的行不含这些空格——余量按不含空格算，compat ≤ 14 的
  // 每行 0.5em 上限不适用，只剩「缺口 ≤ 0.5em × 可挤标点数」。隔着字的空格没有这个效果。
  const gap = sumWidth(items, trimSpaces(chars, i, start + 1), i);
  const tail: LbSqueezeHead = {
    head: opener ? used + item.width - item.auto - avail : deficit - kept,
    forced: forced || gap > 0,
    glue: 0,
    glueEm: 0,
  };
  // 可压的中西文间距：拉进后行内的（行尾字的不占宽）。只量过放不下的是汉字（y38）；西文词归 shrinkLatinWord。
  for (let x = start; !isAscii(item.ch) && x < end - 1; x += 1) {
    tail.glue! += items[x]!.auto;
    tail.glueEm! += items[x]!.auto / items[x]!.size;
  }
  const pushed = trimSpaces(
    chars,
    breakPoint(chars, i, start, lastBreak, flags.kinsoku),
    start + 1,
  );
  // 推走后的行尾字不带中西文间距（与 total 去掉 last.auto 同理；k_exact20_nogrid p8「…30|日」）。
  const leftover =
    avail - sumWidth(items, start, pushed) + (pushed > start ? items[pushed - 1]!.auto : 0);
  // 「缺口须小于首字宽」的保护（= 推走后的行本身放得下）：开引号单元不受它限制（r13，compat 14 / 15）。
  if (!opener && deficit - kept - gap >= item.width) return null;
  const count = squeezeChars(items, start, pushed);
  if (deficit <= LB_EPS_PX || squeezeAllowed(flags, deficit, leftover, count, k, tail)) return j;
  return null;
}

/**
 * 制表符宽度：index = 它在 items 里的下标，line = 行号，x = 它在行内的起点（px，相对行首）。
 * 每次排到它（含断行后回退重排）都重新结算并写回 items[index].width。
 */
export type LbTabWidth = (index: number, line: number, x: number) => number;

/**
 * 贪心断行（规则版 b1）。widths[k] = 第 k 行可用宽度（超出部分沿用最后一个）。
 * 文字换行（\n）在它后面强制断行，下一行行首的空格保留（y16）；制表符按 tabWidth 结算宽度（y15）。
 * 返回每行首字在 items 里的下标（第一个恒为 0）。
 */
export function breakLines(
  items: readonly LbItem[],
  widths: readonly number[],
  flags: LbBreakFlags,
  tabWidth?: LbTabWidth,
): number[] {
  const chars = items.map((item) => item.ch);
  const glued = new Set<number>();
  items.forEach((item, index) => {
    if (item.glue) glued.add(index);
  });
  registerGluedPositions(chars, glued);
  const active = punctuationActive(flags);
  const starts = [0];
  const n = items.length;
  let i = 0;
  while (i < n) {
    const avail = widths[Math.min(starts.length - 1, widths.length - 1)] ?? 0;
    const start = i;
    let used = 0;
    let lastBreak: number | null = null;
    let forced = false;
    while (i < n) {
      const item = items[i]!;
      if (i > start && canBreakBefore(chars, i, flags.kinsoku)) lastBreak = i;
      if (isNewline(item.ch)) {
        i += 1;
        forced = true;
        break;
      }
      if (isTab(item.ch) && tabWidth) item.width = tabWidth(i, starts.length - 1, used);
      if (isLineEndSpace(item.ch) || used + item.width - item.auto <= avail + LB_EPS_PX) {
        used += item.width;
        i += 1;
        continue;
      }
      const ctx = { i, start, used, avail, lastBreak };
      const pulled =
        (active ? pullIn(items, chars, ctx, flags) : null) ??
        shrinkLatinWord(items, chars, ctx, flags);
      if (pulled !== null) i = pulled;
      break;
    }
    if (i >= n) break;
    if (forced) {
      starts.push(i);
      continue;
    }
    let brk = breakPoint(chars, i, start, lastBreak, flags.kinsoku);
    // 本行没有断行机会（brk 落在词中间或行首）：keepWords 整词留在本行，否则逐字断开。
    const midWord = brk <= start || !canBreakBefore(chars, brk, flags.kinsoku);
    if (midWord && flags.keepWords) brk = nextBreak(chars, Math.max(brk, start), flags.kinsoku);
    else if (brk <= start) brk = i > start ? i : start + 1;
    while (brk < n && isLineEndSpace(chars[brk]!)) brk += 1;
    if (brk >= n) break;
    starts.push(brk);
    i = brk;
  }
  return starts;
}
