/**
 * xlsx_sort_range：区域内按多键稳定排序，按行整体搬（值、公式、样式一起走），
 * 区域外的列、行高、其它表的引用都不动（与 Excel「排序」一致）。
 *
 * 比较规则（与 Excel 一致）：数字 < 文本 < 逻辑值，文本不分大小写；空格不论升降序总在最后。
 * 搬动的公式按行偏移 translateFormula（相对引用跟着走，$ 不动）。
 * 挂在格子上的批注（含旧式批注框、线程批注）和单格超链接跟着行走；条件格式、数据验证留在原位（Excel 一致）。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { materializeSharedFormulas } from "./xlsx-formula-text.mjs";
import { NO_LAYOUT_CHANGE, readSharedStringList, readSheetXml, resolveSheet } from "./xlsx-op-parts.mjs";
import { moveCellRef, permuteSheetNotes } from "./xlsx-op-structure-parts.mjs";
import { MAX_COL, MAX_ROW, parseRangeText, translateFormula } from "./xlsx-ref-shift.mjs";
import {
  cellOpenTag,
  ensureRow,
  parseBox,
  parseColumn,
  parseSheetRows,
  renderSheetRows,
  replaceOpenAttrValue,
  rowIndexMap,
} from "./xlsx-sheet-rows.mjs";
import { attr, cellValue, decodeXmlOnce, escapeXml } from "./xlsx-xml.mjs";

const MAX_SORT_KEYS = 64;
const TYPE_RANK = Object.freeze({ number: 0, text: 1, boolean: 2, blank: 3 });
const NUMBER_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: false });

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

/** 一格的排序值：{ rank, value }。 */
export function sortValue(cellXml, sharedStrings) {
  if (!cellXml) return { rank: TYPE_RANK.blank, value: null };
  const type = attr(cellOpenTag(cellXml), "t");
  // cellValue 按整段找 t 属性，会撞上 `<f t="shared">`；换成只带 t 的开始标签再取值。
  const text = cellValue(cellXml.replace(/^<c\b[^>]*?(\/?)>/, (_, s) => `<c t="${type}"${s}>`), sharedStrings);
  if (text === "") return { rank: TYPE_RANK.blank, value: null };
  if (type === "b") return { rank: TYPE_RANK.boolean, value: text === "TRUE" ? 1 : 0 };
  if (type === "e") return { rank: TYPE_RANK.text, value: text };
  if ((type === "" || type === "n") && NUMBER_RE.test(text.trim())) return { rank: TYPE_RANK.number, value: Number(text) };
  return { rank: TYPE_RANK.text, value: text };
}

/** 比较两个排序值；空格总在最后，descending 只翻转非空部分。 */
export function compareSortValues(a, b, descending) {
  if (a.rank === TYPE_RANK.blank || b.rank === TYPE_RANK.blank) return (a.rank === TYPE_RANK.blank) - (b.rank === TYPE_RANK.blank);
  let order = a.rank - b.rank;
  if (order === 0) order = a.rank === TYPE_RANK.text ? collator.compare(a.value, b.value) : a.value - b.value;
  return descending ? -order : order;
}

function parseKeys(op, box) {
  const keys = op?.keys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_SORT_KEYS) {
    throw invalid(`keys must have 1..${MAX_SORT_KEYS} entries`);
  }
  return keys.map((key) => {
    const col = parseColumn(key?.col, MAX_COL);
    if (col < box.left || col > box.right) throw invalid(`sort key column ${key.col} is outside ${op.range}`);
    return { col, descending: key?.descending === true };
  });
}

/** 区域里不能有合并单元格（搬行会把合并区切开），也不能有数组公式（范围不随行走）。 */
function rejectUnsafe(xml, model, box) {
  for (const m of xml.matchAll(/<mergeCell\b[^>]*\bref="([^"]+)"/g)) {
    const ref = parseRangeText(m[1]);
    const to = ref?.to ?? ref?.from;
    if (!ref || to.row < box.top || ref.from.row > box.bottom || to.col < box.left || ref.from.col > box.right) continue;
    throw invalid(`range ${m[1]} is merged; unmerge it before sorting`);
  }
  for (const row of model.rows) {
    if (row.r < box.top || row.r > box.bottom) continue;
    const arrayCell = row.cells.find((cell) => cell.col >= box.left && cell.col <= box.right && /<f\b[^>]*\bt="array"/.test(cell.xml));
    if (arrayCell) throw invalid("range contains an array formula; sorting it is not supported");
  }
}

function moveFormulas(cellXml, dRow) {
  if (dRow === 0) return cellXml;
  return cellXml.replace(/(<f\b[^>]*?(?<!\/)>)([\s\S]*?)(<\/f>)/, (whole, open, text, close) => {
    const next = translateFormula(decodeXmlOnce(text), dRow, 0);
    return `${open}${escapeXml(next)}${close}`;
  });
}

/** 执行 xlsx_sort_range（注册表处理器，scope = "parts"）。 */
export function sortRange(parts, op, ctx) {
  const sheet = resolveSheet(parts, ctx, op?.sheet_id);
  const xml = readSheetXml(parts, sheet);
  const box = parseBox(op?.range, MAX_ROW, MAX_COL);
  const keys = parseKeys(op, box);
  const top = op?.has_header === true ? box.top + 1 : box.top;
  if (top >= box.bottom) return NO_LAYOUT_CHANGE;
  const model = parseSheetRows(xml);
  rejectUnsafe(xml, model, box);
  materializeSharedFormulas(model);
  const sharedStrings = readSharedStringList(parts);
  const rows = rowIndexMap(model);
  const inBox = (cell) => cell.col >= box.left && cell.col <= box.right;
  const records = [];
  for (let r = top; r <= box.bottom; r += 1) {
    const cells = rows.get(r)?.cells.filter(inBox) ?? [];
    const byCol = new Map(cells.map((cell) => [cell.col, cell.xml]));
    records.push({ r, cells, sort: keys.map((key) => sortValue(byCol.get(key.col), sharedStrings)) });
  }
  // Array.prototype.sort 是稳定排序；同值保持原有先后。
  const sorted = [...records].sort((a, b) => {
    for (let i = 0; i < keys.length; i += 1) {
      const order = compareSortValues(a.sort[i], b.sort[i], keys[i].descending);
      if (order !== 0) return order;
    }
    return 0;
  });
  if (sorted.every((record, i) => record.r === records[i].r)) return NO_LAYOUT_CHANGE;
  for (const record of records) {
    const row = rows.get(record.r);
    if (row) row.cells = row.cells.filter((cell) => !inBox(cell));
  }
  sorted.forEach((record, i) => {
    const r = top + i;
    const row = ensureRow(model, rows, r);
    for (const cell of record.cells) row.cells.push({ col: cell.col, xml: moveFormulas(cell.xml, r - record.r) });
  });
  const rowMap = new Map(sorted.map((record, i) => [record.r, top + i]));
  const sheetXml = renderSheetRows(model).replace(/<hyperlink\b[^>]*>/g, (tag) => {
    const ref = attr(tag, "ref");
    const next = ref ? moveCellRef(ref, box, rowMap) : ref;
    return next === ref ? tag : replaceOpenAttrValue(tag, "ref", next);
  });
  parts.write(sheet.path, sheetXml);
  permuteSheetNotes(parts, sheet.path, box, rowMap);
  return NO_LAYOUT_CHANGE;
}

