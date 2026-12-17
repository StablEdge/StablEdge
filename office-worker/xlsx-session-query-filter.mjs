/**
 * query kind "filterValues" / "filterRows"（设计附录 A.1b、10「筛选」；批 1 定的 kind，批 2 写）。
 * 只算视图，不改文件、不进撤销。数据区 = autoFilter 范围里表头行之后的行（表头行和范围外的行永远可见）。
 * 值口径：显示值 v（套过数字格式、已叠加草稿），空白格为 ""。行列 0 基、闭区间。
 *
 * filterValues { sheetId, col, search?, limit } → { values: [{ text, count }], truncated }
 *   数据区里这一列的去重值和出现次数；search 不分大小写按包含过滤；按 Excel 习惯排序（数字按大小、文本按字典序，空白最后）。
 * filterRows { sheetId, filters: [{ col, values: string[] | null, blanks }] } → { visibleRows: [{ start, end }] }
 *   每列：values 为 null 表示非空值都放行，否则只放行列出的值；blanks 决定空白格。各列取「且」。
 *   没有 autoFilter 或没有条件时整表可见。
 */

import { BLOCK_ROWS } from "./xlsx-session-constants.mjs";
import { registerQueryKind } from "./xlsx-session-query.mjs";
import { readRange, sheetData, sheetLayout } from "./xlsx-session-sheet.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

/** Excel 最后一行的 0 基下标；可见区间收尾用（前端按行数夹）。 */
const LAST_ROW = 1_048_575;
const MAX_VALUES_LIMIT = 10_000;
const BLANK = "";
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

/** 数据区（表头行之后到范围末行）；没有 autoFilter 返回 null。 */
function dataArea(session, sheetId) {
  const af = sheetLayout(session, sheetId).autoFilter;
  if (!af) return null;
  return { r0: af.startRow + 1, r1: af.endRow, c0: af.startCol, c1: af.endCol };
}

/**
 * 按行回调数据区每一行在 cols 列上的显示值（Map<列, 文本>，没内容的列不在里面）。
 * 文件用到范围以外的行一次回调 onBlankTail(start, end)，不逐行走。
 */
function forEachDataRow(session, sheetId, area, cols, onRow, onBlankTail) {
  if (area.r1 < area.r0 || cols.length === 0) return;
  const c0 = Math.min(...cols);
  const c1 = Math.max(...cols);
  const lastUsed = Math.min(area.r1, sheetData(session, sheetId).maxRow);
  for (let start = area.r0; start <= lastUsed; start += BLOCK_ROWS) {
    const end = Math.min(lastUsed, start + BLOCK_ROWS - 1);
    const byRow = new Map(readRange(session, sheetId, { r0: start, r1: end, c0, c1 }).map((row) => [row.r, row.cells]));
    for (let r = start; r <= end; r += 1) {
      const values = new Map();
      for (const cell of byRow.get(r) ?? []) if (cell.v !== BLANK) values.set(cell.c, cell.v);
      onRow(r, values);
    }
  }
  const tailStart = Math.max(area.r0, lastUsed + 1);
  if (tailStart <= area.r1) onBlankTail(tailStart, area.r1);
}

function compareValues(a, b) {
  if (a.text === BLANK || b.text === BLANK) return (a.text === BLANK) - (b.text === BLANK);
  const na = Number(a.text);
  const nb = Number(b.text);
  const aNum = a.text.trim() !== "" && Number.isFinite(na);
  const bNum = b.text.trim() !== "" && Number.isFinite(nb);
  if (aNum && bNum) return na - nb;
  if (aNum !== bNum) return aNum ? -1 : 1;
  return collator.compare(a.text, b.text);
}

function filterValues(session, query) {
  const sheetId = String(query?.sheetId ?? "");
  const col = Number(query?.col);
  if (!Number.isInteger(col) || col < 0) throw invalid(`filterValues: bad col ${query?.col}`);
  const limit = Math.max(1, Math.min(MAX_VALUES_LIMIT, Number(query?.limit) || MAX_VALUES_LIMIT));
  const search = String(query?.search ?? "").toLocaleLowerCase();
  const area = dataArea(session, sheetId);
  if (!area) return { values: [], truncated: false };
  const counts = new Map();
  const add = (text, n) => {
    if (search && !text.toLocaleLowerCase().includes(search)) return;
    counts.set(text, (counts.get(text) ?? 0) + n);
  };
  forEachDataRow(
    session,
    sheetId,
    area,
    [col],
    (_r, values) => add(values.get(col) ?? BLANK, 1),
    (start, end) => add(BLANK, end - start + 1),
  );
  const values = [...counts].map(([text, count]) => ({ text, count })).sort(compareValues);
  return { values: values.slice(0, limit), truncated: values.length > limit };
}

function normalizeFilters(list) {
  if (!Array.isArray(list)) throw invalid("filterRows: filters must be an array");
  return list.map((item) => {
    const col = Number(item?.col);
    if (!Number.isInteger(col) || col < 0) throw invalid(`filterRows: bad col ${item?.col}`);
    const values = Array.isArray(item?.values) ? new Set(item.values.map(String)) : null;
    return { col, values, blanks: Boolean(item?.blanks) };
  });
}

function passes(filters, values) {
  for (const { col, values: allowed, blanks } of filters) {
    const text = values.get(col) ?? BLANK;
    const ok = text === BLANK ? blanks : allowed === null || allowed.has(text);
    if (!ok) return false;
  }
  return true;
}

/** 可见行区间收集：相邻的并成一段。 */
function spanCollector() {
  const spans = [];
  return {
    add(start, end) {
      const last = spans[spans.length - 1];
      if (last && last.end + 1 >= start) last.end = Math.max(last.end, end);
      else spans.push({ start, end });
    },
    spans,
  };
}

function filterRows(session, query) {
  const sheetId = String(query?.sheetId ?? "");
  const filters = normalizeFilters(query?.filters);
  const area = filters.length > 0 ? dataArea(session, sheetId) : null;
  if (!area || area.r1 < area.r0) return { visibleRows: [{ start: 0, end: LAST_ROW }] };
  const out = spanCollector();
  if (area.r0 > 0) out.add(0, area.r0 - 1);
  const blankRowShown = passes(filters, new Map());
  forEachDataRow(
    session,
    sheetId,
    area,
    filters.map((f) => f.col),
    (r, values) => {
      if (passes(filters, values)) out.add(r, r);
    },
    (start, end) => {
      if (blankRowShown) out.add(start, end);
    },
  );
  if (area.r1 < LAST_ROW) out.add(area.r1 + 1, LAST_ROW);
  return { visibleRows: out.spans };
}

registerQueryKind("filterValues", filterValues);
registerQueryKind("filterRows", filterRows);
