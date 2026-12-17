/**
 * 状态栏选区统计（0.4.5.x，批 3）的纯函数：什么时候查、查回来怎么显示。照 Excel：
 * - 只选一格、选中的是浮动对象时不显示（也不查）；
 * - 非空格少于 2 个时不显示；
 * - 有数值（含日期）时显示「平均值 / 计数 / 求和」，全是文本时只显示「计数」。
 * - 筛掉的行不计：Canvas 的筛选只在前端（worker 不知道），当前表有生效的筛选时，把选区和可见行
 *   区间（filterRows 的 visibleRows，0 基、两端包含，和 XlsxRange.r0 / r1 同一基准，不换算）求交，切成只含
 *   可见行的块再发；查询协议不变。同一个原选区切出来的块互不重叠，用户本来就选了多块且重叠的
 *   仍由 worker 去重。切完超过 XLSX_STATS_MAX_BLOCKS（1000）块，或选区整块都被筛掉时不查、不显示。
 *   隐藏行和文件里存着的筛选由 worker 按行索引跳过。
 */
import type { XlsxRange, XlsxSpan, XlsxStatsResult } from "../../../generated/commands";
import type { XlsxSelection } from "../interaction/selectionTypes";

export const XLSX_STATS_DEBOUNCE_MS = 150;
/** 按筛选切块后最多发这么多块，再多就不查、不显示（筛选结果很碎时请求太大）。 */
export const XLSX_STATS_MAX_BLOCKS = 1000;
/** 统计值的有效数字位数，照 Excel 状态栏（常规格式）：50/3 显示 16.66666667。 */
export const STATS_SIGNIFICANT_DIGITS = 10;
/** 整数部分已有这么大时不再按有效数字舍入整数位（求和不能把末几位变成 0），只去掉小数。 */
const STATS_INTEGER_LIMIT = 10 ** STATS_SIGNIFICANT_DIGITS;

/** 要统计的选区；不用查时返回 null。 */
export function statsRanges(selection: XlsxSelection | null): XlsxRange[] | null {
  if (!selection || selection.object || selection.ranges.length === 0) return null;
  const [only] = selection.ranges;
  if (selection.ranges.length === 1 && only && only.r0 === only.r1 && only.c0 === only.c1) {
    return null;
  }
  return selection.ranges;
}

/**
 * 选区和可见行区间求交：visibleRows 为 null（没有筛选）时原样返回 ranges；否则每块按可见行切开，
 * 列不变。超过 XLSX_STATS_MAX_BLOCKS 块返回 null。行号都是 0 基、两端包含。
 */
export function visibleStatsRanges(
  ranges: readonly XlsxRange[],
  visibleRows: readonly XlsxSpan[] | null,
): XlsxRange[] | null {
  if (!visibleRows) return [...ranges];
  const out: XlsxRange[] = [];
  for (const range of ranges) {
    for (const span of visibleRows) {
      const r0 = Math.max(range.r0, span.start);
      const r1 = Math.min(range.r1, span.end);
      if (r0 > r1) continue;
      if (out.length === XLSX_STATS_MAX_BLOCKS) return null;
      out.push({ ...range, r0, r1 });
    }
  }
  return out;
}

export type XlsxStatsQuery = { kind: "stats"; sheetId: string; ranges: XlsxRange[] };

/** 要发的 stats 请求；不用查（单格、选中对象、整块被筛掉、切块超上限）时返回 null。 */
export function statsQuery(
  sheetId: string,
  selection: XlsxSelection | null,
  visibleRows: readonly XlsxSpan[] | null,
): XlsxStatsQuery | null {
  const base = statsRanges(selection);
  const ranges = base ? visibleStatsRanges(base, visibleRows) : null;
  return ranges && ranges.length > 0 ? { kind: "stats", sheetId, ranges } : null;
}

export type XlsxStatsView = { average: number | null; count: number; sum: number | null };

export function statsView(stats: XlsxStatsResult | null): XlsxStatsView | null {
  if (!stats || stats.count < 2) return null;
  const numeric = stats.numericCount > 0;
  return {
    average: numeric ? stats.average : null,
    count: stats.count,
    sum: numeric ? stats.sum : null,
  };
}

/**
 * 按界面语言分组，取 STATS_SIGNIFICANT_DIGITS 位有效数字（顺手收掉浮点尾差）；
 * 整数部分更长时整数位全留、不带小数。
 */
export function formatStatNumber(value: number, locale: string): string {
  const options: Intl.NumberFormatOptions =
    Math.abs(value) >= STATS_INTEGER_LIMIT
      ? { maximumFractionDigits: 0 }
      : { maximumSignificantDigits: STATS_SIGNIFICANT_DIGITS };
  try {
    return new Intl.NumberFormat(locale, options).format(value);
  } catch {
    return String(value);
  }
}
