/**
 * query kind "stats"（设计附录 A.1b）：状态栏的求和 / 平均 / 计数，以及删表前判断表里有没有内容。
 * 原定批 1 的 kind，一直没登记（调用一律 NOT_IMPLEMENTED）；0.4.5.x 状态栏要用，批 3 补上。
 * - count：显示值非空的格（含文本、逻辑值、错误值、日期）；
 * - numericCount / sum / average / min / max：只算数值和日期（Excel 状态栏不把逻辑值、数字文本当数）。
 * - 照 Excel 状态栏：隐藏行和筛选掉的行不计（行索引 hiddenRows，即表 XML 里 hidden="1" 的行；
 *   文件里存着的筛选结果也是这样标的。会话里隐藏 / 取消隐藏行走 xlsx_set_row_height 改表 XML，
 *   replacePart 作废行索引，下次统计读到的就是编辑后的状态）。隐藏列照算。
 *   Canvas 里点的筛选只是前端视图（filterRows 不改文件），worker 不知道，那些行仍计入。
 * - 整行 / 整列选区先夹到表里实际用到的范围；按行分段读，空格不进 readRange 结果。
 * - 多块选区里重叠的格只算一次。
 * query = { sheetId, ranges }，结果 { count, numericCount, sum, average, min, max }。
 */

import { registerQueryKind } from "./xlsx-session-query.mjs";
import { sheetRowIndex } from "./xlsx-session-rows.mjs";
import { readRange, sheetData } from "./xlsx-session-sheet.mjs";

/** 每次读这么多行。 */
const STATS_CHUNK_ROWS = 2000;
const NUMERIC_TYPES = new Set(["n", "d"]);

/** 选区夹到表的实际范围；整块都在表外返回 null。 */
export function clampRange(range, maxRow, maxCol) {
  const r0 = Math.max(0, range.r0);
  const c0 = Math.max(0, range.c0);
  const r1 = Math.min(range.r1, maxRow);
  const c1 = Math.min(range.c1, maxCol);
  return r1 < r0 || c1 < c0 ? null : { r0, r1, c0, c1 };
}

/** 新的累加器。 */
export function emptyStats() {
  return { count: 0, numericCount: 0, sum: 0, min: null, max: null };
}

/** 一格计入累加器（cell 是 readRange 编码后的 XlsxBlockCell）。 */
export function addCell(acc, cell) {
  if (cell.v === "") return;
  acc.count += 1;
  if (!NUMERIC_TYPES.has(cell.t) || typeof cell.n !== "number" || !Number.isFinite(cell.n)) return;
  acc.numericCount += 1;
  acc.sum += cell.n;
  acc.min = acc.min === null ? cell.n : Math.min(acc.min, cell.n);
  acc.max = acc.max === null ? cell.n : Math.max(acc.max, cell.n);
}

export function finishStats(acc) {
  return { ...acc, average: acc.numericCount > 0 ? acc.sum / acc.numericCount : null };
}

/**
 * readRange 的一段行计入累加器：hidden（隐藏行号的 Set）里的行整行跳过；
 * seen 给了（多块选区）就按「行:列」去重，只算第一次见到的格。
 */
export function addRows(acc, rows, hidden, seen) {
  for (const row of rows) {
    if (hidden.has(row.r)) continue;
    for (const cell of row.cells) {
      if (seen) {
        const key = `${row.r}:${cell.c}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      addCell(acc, cell);
    }
  }
}

function stats(session, query) {
  const { sheetId } = query;
  const data = sheetData(session, sheetId);
  const hidden = new Set(sheetRowIndex(session, sheetId).hiddenRows);
  const acc = emptyStats();
  const ranges = (query.ranges ?? []).map((range) => clampRange(range, data.maxRow, data.maxCol)).filter(Boolean);
  const seen = ranges.length > 1 ? new Set() : null;
  for (const range of ranges) {
    for (let r0 = range.r0; r0 <= range.r1; r0 += STATS_CHUNK_ROWS) {
      const r1 = Math.min(range.r1, r0 + STATS_CHUNK_ROWS - 1);
      addRows(acc, readRange(session, sheetId, { r0, r1, c0: range.c0, c1: range.c1 }), hidden, seen);
    }
  }
  return finishStats(acc);
}

registerQueryKind("stats", stats);
