/**
 * Canvas 版筛选状态（设计 10「筛选」，批 2 迁移交互）：一张表的列 → 允许值集合，纯数据、不可变更新。
 * - 没有这一列的键 = 这列不筛；空集合 = 这列全部隐藏（和 XlsxFilterDropdown 的语义一致）。
 * - 空白格的值是 ""：发给 worker 时拆成 blanks 标记，values 里不带空串。
 * 筛选只是视图，不进撤销、不保存（设计 13 待定 5：照旧不保存）。
 */
import type { XlsxColumnFilter } from "../../../generated/commands";

/** 一次 filterValues 最多取的去重值个数（同 XlsxFilterDropdown 的 MAX_FILTER_OPTIONS）。 */
export const XLSX_FILTER_VALUE_LIMIT = 1000;
export const XLSX_FILTER_BLANK = "";

export type XlsxColumnFilters = ReadonlyMap<number, ReadonlySet<string>>;

export const NO_FILTERS: XlsxColumnFilters = new Map();

/** 设一列的允许值；allowed 为 null 表示这列取消筛选。 */
export function withColumnFilter(
  filters: XlsxColumnFilters,
  col: number,
  allowed: ReadonlySet<string> | null,
): XlsxColumnFilters {
  const next = new Map(filters);
  if (allowed === null) next.delete(col);
  else next.set(col, new Set(allowed));
  return next;
}

/** 发给 worker filterRows 的条件，按列号排序（结果稳定，便于比较）。 */
export function toQueryFilters(filters: XlsxColumnFilters): XlsxColumnFilter[] {
  return [...filters.entries()]
    .sort(([a], [b]) => a - b)
    .map(([col, allowed]) => ({
      col,
      values: [...allowed].filter((value) => value !== XLSX_FILTER_BLANK),
      blanks: allowed.has(XLSX_FILTER_BLANK),
    }));
}

export function hasFilters(filters: XlsxColumnFilters): boolean {
  return filters.size > 0;
}
