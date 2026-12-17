/**
 * query kind "rangeText"（设计附录 A.1b，批 1）：Ctrl+C 复制的文本，照 Excel 给 TSV 和 HTML 两份。
 * 取显示值（套过数字格式的 v）；只复制 ranges[0]（Excel 也不复制不连续的多块）。
 * 整行 / 整列选区先夹到表里实际用到的范围，空行照样输出空行。
 * query = { sheetId, ranges }，结果 { tsv, html, cellCount }。
 */

import { registerQueryKind } from "./xlsx-session-query.mjs";
import { readRange, sheetData } from "./xlsx-session-sheet.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

/** 一次最多复制的格数（含空格），超了报 TOO_LARGE，前端提示缩小选区。 */
const RANGE_TEXT_MAX_CELLS = 2_000_000;
const NEEDS_QUOTE = /[\t\r\n"]/;
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

/** TSV 单元：含制表符、换行、引号时加引号，引号双写（Excel 粘贴能还原）。 */
function tsvCell(text) {
  return NEEDS_QUOTE.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function htmlCell(text) {
  return text.replace(/[&<>"]/g, (ch) => HTML_ESCAPES[ch]).replace(/\r?\n/g, "<br>");
}

function rangeText(session, query) {
  const { sheetId } = query;
  const range = query.ranges?.[0];
  if (!range) return { tsv: "", html: "", cellCount: 0 };
  const data = sheetData(session, sheetId);
  const r0 = Math.max(0, range.r0);
  const c0 = Math.max(0, range.c0);
  // 整行 / 整列选中时不输出表外的大片空白；选区本身在表外时至少给一格
  const r1 = Math.max(r0, Math.min(range.r1, data.maxRow));
  const c1 = Math.max(c0, Math.min(range.c1, data.maxCol));
  const cellCount = (r1 - r0 + 1) * (c1 - c0 + 1);
  if (cellCount > RANGE_TEXT_MAX_CELLS) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.XLSX_TOO_LARGE, `rangeText: ${cellCount} cells exceeds ${RANGE_TEXT_MAX_CELLS}`);
  }
  const byRow = new Map(readRange(session, sheetId, { r0, r1, c0, c1 }).map((row) => [row.r, row.cells]));
  const tsvLines = [];
  const htmlRows = [];
  for (let r = r0; r <= r1; r += 1) {
    const values = new Array(c1 - c0 + 1).fill("");
    for (const cell of byRow.get(r) ?? []) values[cell.c - c0] = cell.v;
    tsvLines.push(values.map(tsvCell).join("\t"));
    htmlRows.push(`<tr>${values.map((v) => `<td>${htmlCell(v)}</td>`).join("")}</tr>`);
  }
  return {
    tsv: `${tsvLines.join("\r\n")}\r\n`,
    html: `<table>${htmlRows.join("")}</table>`,
    cellCount,
  };
}

registerQueryKind("rangeText", rangeText);
