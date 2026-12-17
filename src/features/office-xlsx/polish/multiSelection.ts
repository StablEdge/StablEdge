import {
  XLSX_MULTI_RANGE_ERROR,
  XLSX_MULTI_RANGE_MAX,
  type XlsxMultiRangeError,
} from "./constants";
import {
  normalizeRange,
  rangeCellCount,
  rangeContains,
  type XlsxCellPosLike,
  type XlsxRangeLike,
} from "./rangeTypes";

/**
 * Ctrl 多选区的纯函数：追加区域、拆成互不重叠的矩形（统计和读屏「共 N 个单元格」不重复计数）、
 * 表头高亮区段、剪切 / 复制能否进行、Enter / Tab 在多个区域里轮转活动格。
 * 选区状态本身归批 1 的 selectionModel（ranges + activeRange + active），这里只算。
 */

export type XlsxSpan = { start: number; end: number };
export type XlsxRangeCheck = { ok: true } | { ok: false; error: XlsxMultiRangeError };

/** Ctrl+单击 / 拖选追加一块；新块成为活动区域。超过上限时不追加。 */
export function appendRange(
  ranges: readonly XlsxRangeLike[],
  range: XlsxRangeLike,
): { ranges: XlsxRangeLike[]; activeRange: number; check: XlsxRangeCheck } {
  if (ranges.length >= XLSX_MULTI_RANGE_MAX) {
    return {
      ranges: [...ranges],
      activeRange: ranges.length - 1,
      check: { ok: false, error: XLSX_MULTI_RANGE_ERROR.TOO_MANY },
    };
  }
  const next = [...ranges, normalizeRange(range)];
  return { ranges: next, activeRange: next.length - 1, check: { ok: true } };
}

function mergeSpans(spans: XlsxSpan[]): XlsxSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const out: XlsxSpan[] = [];
  for (const span of sorted) {
    const last = out.at(-1);
    if (last && span.start <= last.end + 1) last.end = Math.max(last.end, span.end);
    else out.push({ ...span });
  }
  return out;
}

/** 表头要高亮的行 / 列区段（所有区域的并集，相邻的合并）。 */
export function headerSpans(ranges: readonly XlsxRangeLike[], axis: "rows" | "cols"): XlsxSpan[] {
  return mergeSpans(
    ranges.map((r) => (axis === "rows" ? { start: r.r0, end: r.r1 } : { start: r.c0, end: r.c1 })),
  );
}

/** 把可能重叠的多块拆成互不重叠的矩形，按行带从上到下；上下相邻且列段相同的会合并。 */
export function disjointRanges(ranges: readonly XlsxRangeLike[]): XlsxRangeLike[] {
  const list = ranges.map(normalizeRange);
  const cuts = [...new Set(list.flatMap((r) => [r.r0, r.r1 + 1]))].sort((a, b) => a - b);
  const out: XlsxRangeLike[] = [];
  let open: XlsxRangeLike[] = [];
  for (let i = 0; i + 1 < cuts.length; i += 1) {
    const top = cuts[i] ?? 0;
    const bottom = (cuts[i + 1] ?? top + 1) - 1;
    const spans = mergeSpans(
      list.filter((r) => r.r0 <= top && r.r1 >= bottom).map((r) => ({ start: r.c0, end: r.c1 })),
    );
    const sameAsOpen =
      open.length === spans.length &&
      open.every((r, k) => r.c0 === spans[k]?.start && r.c1 === spans[k]?.end && r.r1 + 1 === top);
    if (sameAsOpen) {
      for (const r of open) r.r1 = bottom;
      continue;
    }
    out.push(...open);
    open = spans.map((s) => ({ r0: top, c0: s.start, r1: bottom, c1: s.end }));
  }
  out.push(...open);
  return out;
}

/** 选中的格子数，重叠的格只算一次。 */
export function uniqueCellCount(ranges: readonly XlsxRangeLike[]): number {
  return disjointRanges(ranges).reduce((sum, r) => sum + rangeCellCount(r), 0);
}

/** 剪切只能对单个区域（照 Excel：「不能对多重选定区域执行此操作」）。 */
export function canCutRanges(ranges: readonly XlsxRangeLike[]): XlsxRangeCheck {
  return ranges.length <= 1 ? { ok: true } : { ok: false, error: XLSX_MULTI_RANGE_ERROR.CUT_MULTI };
}

/** 多块复制：所有块的行完全相同，或列完全相同时才能复制（照 Excel），粘贴时按位置拼成一块。 */
export function canCopyRanges(ranges: readonly XlsxRangeLike[]): XlsxRangeCheck {
  if (ranges.length <= 1) return { ok: true };
  const [first, ...rest] = ranges.map(normalizeRange);
  if (!first) return { ok: true };
  const sameRows = rest.every((r) => r.r0 === first.r0 && r.r1 === first.r1);
  const sameCols = rest.every((r) => r.c0 === first.c0 && r.c1 === first.c1);
  return sameRows || sameCols
    ? { ok: true }
    : { ok: false, error: XLSX_MULTI_RANGE_ERROR.COPY_SHAPE };
}

export type XlsxCycleAxis = "down" | "right";

/**
 * 在多块选区里移动活动格（选区不变）：Enter = 先往下，到底换下一列；Tab = 先往右，到头换下一行。
 * 走出当前块就进下一块（Shift 反向则进上一块），最后一块之后回到第一块。
 */
export function cycleActiveCell(
  ranges: readonly XlsxRangeLike[],
  activeRange: number,
  active: XlsxCellPosLike,
  axis: XlsxCycleAxis,
  backward: boolean,
): { activeRange: number; active: XlsxCellPosLike } {
  const index = Math.min(Math.max(activeRange, 0), ranges.length - 1);
  const current = ranges[index];
  if (!current) return { activeRange, active };
  const range = normalizeRange(current);
  const pos = rangeContains(range, active) ? active : { row: range.r0, col: range.c0 };
  const step = backward ? -1 : 1;
  const inner = axis === "down" ? "row" : "col";
  const outer = axis === "down" ? "col" : "row";
  const lo = { row: range.r0, col: range.c0 };
  const hi = { row: range.r1, col: range.c1 };
  const next = { ...pos };
  next[inner] += step;
  if (next[inner] >= lo[inner] && next[inner] <= hi[inner])
    return { activeRange: index, active: next };
  next[inner] = backward ? hi[inner] : lo[inner];
  next[outer] += step;
  if (next[outer] >= lo[outer] && next[outer] <= hi[outer])
    return { activeRange: index, active: next };
  const nextIndex = (index + step + ranges.length) % ranges.length;
  const target = normalizeRange(ranges[nextIndex] ?? range);
  return {
    activeRange: nextIndex,
    active: backward ? { row: target.r1, col: target.c1 } : { row: target.r0, col: target.c0 },
  };
}
