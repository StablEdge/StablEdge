/**
 * 表 XML 的行索引（设计附录 A.1b）：sheetData / readRange / layout 共用，第一次用到这张表时建，
 * 缓存在 session.derived.rowIndex（replacePart 改到这张表、换底稿、关会话时由 core 作废）。
 *
 * 行索引 = 每个 `<row>` 的起点偏移 + 0 基行号 + 本行最后一格的 0 基列号，外加行高 / 隐藏行。
 * 只按窗口切片读 source（内存版 slice 不复制，落盘版按窗口读盘），不把整表转成字符串。
 * 落盘的 source 已带 rowOffsets（边解压边建），这里直接用，不再扫一遍 `<row`。
 */

import { RowIndexBuilder, sheetSource } from "./xlsx-session-source.mjs";
import { attr, splitCellRef } from "./xlsx-xml.mjs";

/** 一次从 source 取的窗口大小。 */
const WINDOW_BYTES = 8 * 1024 * 1024;
/** 找标记时窗口之间的重叠，保证跨窗口的标记不漏。 */
const NEEDLE_OVERLAP_BYTES = 64;
const SHEET_DATA_OPEN = Buffer.from("<sheetData");
const SHEET_DATA_CLOSE = Buffer.from("</sheetData>");
const CELL_OPEN = Buffer.from("<c ");
const CELL_OPEN_BARE = Buffer.from("<c>");
const TAG_END = 0x3e;
const SELF_CLOSE = 0x2f;
const LAST_COL_UNKNOWN = -1;

/**
 * 按窗口读 source 的游标：要的区间落在当前窗口里就不再切。
 * limit：窗口最多读到哪（只取几行时别为了一行从盘上读满一个窗口）。
 */
export function windowReader(source, limit = source.byteLength) {
  let start = 0;
  let buf = Buffer.alloc(0);
  return {
    get(from, to) {
      if (from < start || to > start + buf.length) {
        start = from;
        const end = Math.max(to, Math.min(limit, from + WINDOW_BYTES));
        buf = source.slice(from, Math.min(source.byteLength, end));
      }
      return buf.subarray(from - start, to - start);
    },
  };
}

/** 从 from 往后找 needle 第一次出现的绝对偏移；没有返回 -1。 */
export function findForward(source, needle, from = 0, until = source.byteLength) {
  for (let at = from; at < until; at += WINDOW_BYTES - NEEDLE_OVERLAP_BYTES) {
    const end = Math.min(until, at + WINDOW_BYTES);
    const hit = source.slice(at, end).indexOf(needle);
    if (hit !== -1) return at + hit;
    if (end === until) break;
  }
  return -1;
}

/** 从末尾往前找 needle 最后一次出现的绝对偏移；没有返回 -1。 */
export function findBackward(source, needle) {
  for (let end = source.byteLength; end > 0; end -= WINDOW_BYTES - NEEDLE_OVERLAP_BYTES) {
    const at = Math.max(0, end - WINDOW_BYTES);
    const hit = source.slice(at, end).lastIndexOf(needle);
    if (hit !== -1) return at + hit;
    if (at === 0) break;
  }
  return -1;
}

/** `<sheetData>` 的范围：{ start: 第一个字节, bodyStart, end: `</sheetData>` 的起点 }；自闭合或没有时 body 为空。 */
export function sheetDataBounds(source) {
  const start = findForward(source, SHEET_DATA_OPEN);
  if (start === -1) return { start: source.byteLength, bodyStart: source.byteLength, end: source.byteLength };
  const head = source.slice(start, Math.min(source.byteLength, start + WINDOW_BYTES));
  const openEnd = start + head.indexOf(TAG_END);
  if (head[openEnd - start - 1] === SELF_CLOSE) return { start, bodyStart: openEnd + 1, end: openEnd + 1 };
  const end = findBackward(source, SHEET_DATA_CLOSE);
  return { start, bodyStart: openEnd + 1, end: end === -1 ? source.byteLength : end };
}

function scanRowOffsets(source, bounds) {
  const builder = new RowIndexBuilder();
  for (let at = bounds.bodyStart; at < bounds.end; at += WINDOW_BYTES) {
    builder.push(source.slice(at, Math.min(bounds.end, at + WINDOW_BYTES)), at);
  }
  return builder.finish();
}

/** 行内最后一个 `<c` 的列号；格子没写 r 时按格子个数推（OOXML 规则：缺省 r 顺延）。 */
function lastColumnOf(rowBytes) {
  const at = Math.max(rowBytes.lastIndexOf(CELL_OPEN), rowBytes.lastIndexOf(CELL_OPEN_BARE));
  if (at === -1) return LAST_COL_UNKNOWN;
  const open = rowBytes.subarray(at, rowBytes.indexOf(TAG_END, at) + 1).toString("latin1");
  const ref = splitCellRef(attr(open, "r"));
  if (ref) return ref.col;
  let count = 0;
  for (let pos = rowBytes.indexOf("<c", 0); pos !== -1; pos = rowBytes.indexOf("<c", pos + 2)) {
    const next = rowBytes[pos + 2];
    if (next === 0x20 || next === TAG_END || next === SELF_CLOSE) count += 1;
  }
  return count - 1;
}

/**
 * @typedef {object} SheetRowIndex
 * @property {Uint32Array} offsets   每行 `<row` 的起点（按行号升序）
 * @property {Int32Array} rows       0 基行号
 * @property {Int32Array} lastCols   本行最后一格的 0 基列号，没有格为 -1
 * @property {number} dataEnd        `</sheetData>` 的起点（最后一行的终点）
 * @property {{ start: number, bodyStart: number, end: number }} bounds
 * @property {number} maxRow         最后一行的 0 基行号（含只有格式的行），空表 -1
 * @property {number} maxCol         所有行里最大的末格列号，空表 -1
 * @property {{ row: number, pt: number }[]} heights   带 ht 的行
 * @property {number[]} hiddenRows   hidden="1" 的行（升序）
 */

/** 建行索引。offsets 已有（落盘时建的）就只补行号和末格。 */
export function buildRowIndex(source, knownOffsets) {
  const bounds = sheetDataBounds(source);
  const raw = knownOffsets ?? scanRowOffsets(source, bounds);
  const offsets = raw.filter((offset) => offset >= bounds.bodyStart && offset < bounds.end);
  const count = offsets.length;
  const rows = new Int32Array(count);
  const lastCols = new Int32Array(count);
  const heights = [];
  const hiddenRows = [];
  const reader = windowReader(source);
  let nextRow = 0;
  let maxCol = LAST_COL_UNKNOWN;
  for (let i = 0; i < count; i += 1) {
    const end = i + 1 < count ? offsets[i + 1] : bounds.end;
    const bytes = reader.get(offsets[i], end);
    const open = bytes.subarray(0, bytes.indexOf(TAG_END) + 1).toString("latin1");
    const r = Number(attr(open, "r"));
    const row = Number.isInteger(r) && r > 0 ? r - 1 : nextRow;
    rows[i] = row;
    nextRow = row + 1;
    lastCols[i] = open.endsWith("/>") ? LAST_COL_UNKNOWN : lastColumnOf(bytes);
    maxCol = Math.max(maxCol, lastCols[i]);
    const ht = Number(attr(open, "ht"));
    if (ht > 0) heights.push({ row, pt: ht });
    if (attr(open, "hidden") === "1" || attr(open, "hidden") === "true") hiddenRows.push(row);
  }
  const index = { offsets, rows, lastCols, dataEnd: bounds.end, bounds, heights, hiddenRows, maxCol };
  sortIfNeeded(index);
  index.maxRow = count ? index.rows[count - 1] : LAST_COL_UNKNOWN;
  return index;
}

/** 行号乱序的文件（少见）按行号重排，二分查找要求升序。 */
function sortIfNeeded(index) {
  const { rows } = index;
  let sorted = true;
  for (let i = 1; i < rows.length && sorted; i += 1) sorted = rows[i - 1] <= rows[i];
  if (sorted) return;
  const order = [...rows.keys()].sort((a, b) => rows[a] - rows[b]);
  const ends = [...rows.keys()].map((i) => (i + 1 < rows.length ? index.offsets[i + 1] : index.dataEnd));
  index.ends = Uint32Array.from(order.map((i) => ends[i]));
  index.offsets = Uint32Array.from(order.map((i) => index.offsets[i]));
  index.lastCols = Int32Array.from(order.map((i) => index.lastCols[i]));
  index.rows = Int32Array.from(order.map((i) => rows[i]));
  index.hiddenRows.sort((a, b) => a - b);
}

/** 第 i 条索引对应行的字节终点。 */
export function rowEndAt(index, i) {
  if (index.ends) return index.ends[i];
  return i + 1 < index.offsets.length ? index.offsets[i + 1] : index.dataEnd;
}

/** 第一个行号 ≥ row 的索引位置（没有时等于行数）。 */
export function lowerBound(index, row) {
  let lo = 0;
  let hi = index.rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (index.rows[mid] < row) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 这张表的行索引（已 ensureSheetSource）；没建过就建。 */
export function sheetRowIndex(session, sheetId) {
  const cached = session.derived.rowIndex.get(sheetId);
  if (cached && !(cached instanceof Uint32Array)) return cached;
  const index = buildRowIndex(sheetSource(session, sheetId), cached instanceof Uint32Array ? cached : null);
  session.derived.rowIndex.set(sheetId, index);
  return index;
}
