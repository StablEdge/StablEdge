/**
 * 代码块原文 → 校验结果，并缓存。
 *
 * 只在围栏闭合后调用一次：同一段原文（长对话来回滚动、虚拟列表反复挂载）直接命中缓存，
 * 不重复 JSON.parse 与校验。校验失败且不是安全类错误时，尽量从原始 JSON 里捞出
 * columns / rows 拼成表格（`fallback`），让数据仍然可读；捞不到就为 null，按原代码块显示。
 */
import type { ChartCell, ChartSpec, ChartTable } from "./chartSpec";
import { checkText, ChartSpecError, isPlainObject } from "./chartGuards";
import {
  CHART_ERROR,
  CHART_FALLBACK_TABLE_MAX_ROWS,
  CHART_MAX_COLUMNS,
  CHART_PARSE_CACHE_LIMIT,
  CHART_SECURITY_ERRORS,
  CHART_SOURCE_MAX_CHARS,
  CHART_TEXT_MAX_CHARS,
  type ChartErrorCode,
} from "./constants";
import { validateChartSpec } from "./validateChartSpec";

export type ChartParse =
  | { ok: true; spec: ChartSpec }
  | { ok: false; code: ChartErrorCode; reason: string; fallback: ChartTable | null };

const cache = new Map<string, ChartParse>();

function salvageCell(value: unknown): ChartCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return checkText(value, "cell", CHART_TEXT_MAX_CHARS);
  throw new ChartSpecError(CHART_ERROR.INVALID_FIELD, "cell");
}

function salvageKey(column: unknown): { key: string; label: string } {
  if (typeof column === "string") {
    return { key: column, label: checkText(column, "column", CHART_TEXT_MAX_CHARS) };
  }
  if (isPlainObject(column) && typeof column.key === "string") {
    const label = typeof column.label === "string" ? column.label : column.key;
    return { key: column.key, label: checkText(label, "column", CHART_TEXT_MAX_CHARS) };
  }
  throw new ChartSpecError(CHART_ERROR.INVALID_FIELD, "column");
}

/**
 * 宽松地取 columns / rows：只要单元格都是纯数据、字符串都过安全检查就收，
 * 任何一处可疑就整体放弃（返回 null），宁可显示原代码块也不显示半可信的表。
 */
export function salvageTable(raw: unknown): ChartTable | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null;
  if (raw.columns.length === 0 || raw.columns.length > CHART_MAX_COLUMNS) return null;
  try {
    const columns = raw.columns.map(salvageKey);
    const rows = raw.rows.slice(0, CHART_FALLBACK_TABLE_MAX_ROWS).map((row) => {
      if (Array.isArray(row)) return columns.map((_, index) => salvageCell(row[index]));
      if (isPlainObject(row)) return columns.map((column) => salvageCell(row[column.key]));
      throw new ChartSpecError(CHART_ERROR.INVALID_FIELD, "row");
    });
    return { header: columns.map((column) => column.label), rows };
  } catch {
    return null;
  }
}

function parseUncached(source: string): ChartParse {
  if (source.length > CHART_SOURCE_MAX_CHARS) {
    return { ok: false, code: CHART_ERROR.TOO_LARGE, reason: "source too large", fallback: null };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { ok: false, code: CHART_ERROR.INVALID_JSON, reason: "invalid JSON", fallback: null };
  }
  const result = validateChartSpec(raw);
  if (result.ok) return result;
  const fallback = CHART_SECURITY_ERRORS.has(result.code) ? null : salvageTable(raw);
  return { ...result, fallback };
}

export function parseChartSource(source: string): ChartParse {
  const hit = cache.get(source);
  if (hit) return hit;
  const parsed = parseUncached(source);
  if (cache.size >= CHART_PARSE_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(source, parsed);
  return parsed;
}

export function clearChartParseCacheForTest(): void {
  cache.clear();
}
