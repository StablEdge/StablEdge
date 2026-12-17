/**
 * 按区间读表（批 4，设计附录 A.1 的 readRange）：两条入口共用批 1 的 readRange(session, sheetId, range)。
 *   - query kind "readRange"：前端会话里按 0 基区间读，结果 { rows: XlsxBlockRow[] }。
 *   - worker 方法 xlsx.readRange：Agent 的 office read_range，按路径开临时会话、按表名和 A1 地址读，用完即关。
 * 一次最多读 READ_RANGE_MAX_CELLS 格：Agent 入口超了按整行截断并标 truncated，query 入口超了直接报 OFFICE_OP_INVALID。
 */

import { closeSession, ensureSheetSource, openSessionForPath, readRange } from "./xlsx-session.mjs";
import { registerQueryKind } from "./xlsx-session-query.mjs";
import { parseRangeText } from "./xlsx-ref-shift.mjs";
import { columnLabel } from "./xlsx-xml.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

export const METHOD_XLSX_READ_RANGE = "xlsx.readRange";
export const QUERY_KIND_READ_RANGE = "readRange";
/** 一次读取的格数上限（按区间面积算，不按非空格算）。 */
export const READ_RANGE_MAX_CELLS = 20000;
/** Excel 的行列上限（0 基最大下标 + 1）。 */
export const XLSX_MAX_ROWS = 1048576;
export const XLSX_MAX_COLS = 16384;

/** 0 基闭区间是否合法（已归一化、在表格范围内）。 */
export function isValidRange(range) {
  if (!range || typeof range !== "object") return false;
  const { r0, c0, r1, c1 } = range;
  const ints = [r0, c0, r1, c1].every((n) => Number.isInteger(n) && n >= 0);
  return ints && r0 <= r1 && c0 <= c1 && r1 < XLSX_MAX_ROWS && c1 < XLSX_MAX_COLS;
}

export function rangeArea(range) {
  return (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1);
}

/** A1 地址（A1、B2:D10、$A$1:$C$5，大小写不限，两端顺序不限）→ 0 基闭区间；不是地址返回 null。 */
export function a1ToRange(text) {
  const ref = parseRangeText(text);
  if (!ref) return null;
  const to = ref.to ?? ref.from;
  const range = {
    r0: Math.min(ref.from.row, to.row) - 1,
    c0: Math.min(ref.from.col, to.col) - 1,
    r1: Math.max(ref.from.row, to.row) - 1,
    c1: Math.max(ref.from.col, to.col) - 1,
  };
  return isValidRange(range) ? range : null;
}

/** 0 基闭区间 → A1 地址；单格写成 A1，不写成 A1:A1。 */
export function rangeToA1(range) {
  const start = `${columnLabel(range.c0)}${range.r0 + 1}`;
  if (range.r0 === range.r1 && range.c0 === range.c1) return start;
  return `${start}:${columnLabel(range.c1)}${range.r1 + 1}`;
}

/** 超过格数上限时按整行截断（至少留一行）；一行就超的，再按列截断。 */
export function clampRange(range, maxCells = READ_RANGE_MAX_CELLS) {
  if (rangeArea(range) <= maxCells) return { range, truncated: false };
  const cols = range.c1 - range.c0 + 1;
  if (cols > maxCells) return { range: { ...range, r1: range.r0, c1: range.c0 + maxCells - 1 }, truncated: true };
  const rows = Math.floor(maxCells / cols);
  return { range: { ...range, r1: range.r0 + rows - 1 }, truncated: true };
}

/** 按表名（不区分大小写）或 sheetId 找表；不传时取第一张。 */
export function findSheet(session, sheet) {
  if (sheet == null || sheet === "") {
    const first = session.sheets[0];
    if (first) return first;
  } else {
    const key = String(sheet);
    const lower = key.toLowerCase();
    const hit =
      session.sheets.find((item) => item.sheetId === key) ??
      session.sheets.find((item) => String(item.name).toLowerCase() === lower);
    if (hit) return hit;
  }
  const names = session.sheets.map((item) => item.name).join(", ");
  throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet ${sheet ?? "(first)"} not found; sheets: ${names}`);
}

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

/** query kind：前端会话按 0 基区间读。 */
export function handleReadRangeQuery(session, query) {
  if (!isValidRange(query?.range)) throw invalid("readRange: range must be a normalized 0-based XlsxRange");
  if (rangeArea(query.range) > READ_RANGE_MAX_CELLS) {
    throw invalid(`readRange: at most ${READ_RANGE_MAX_CELLS} cells per query`);
  }
  return { rows: readRange(session, query.sheetId, query.range) };
}

/**
 * worker 方法 xlsx.readRange。params = { path, tmpDir, sheet?, range }，path 已由 Rust 按文件访问范围校验。
 * 返回 { sheetId, sheetName, sheets, range（实际读的 A1 地址）, requested, truncated, rows }。
 */
export async function readXlsxRange(params) {
  const requested = a1ToRange(params?.range);
  if (!requested) throw invalid(`read_range: range must be an A1 address such as A1:D20, got ${params?.range}`);
  const session = await openSessionForPath(params.path, { tmpDir: params.tmpDir });
  try {
    const sheet = findSheet(session, params.sheet);
    const { range, truncated } = clampRange(requested);
    // readRange 是同步的，表 XML 要先备好（大表这一步会落盘）；query 入口由批 1 的 handleQuery 备
    await ensureSheetSource(session, sheet.sheetId);
    return {
      sheetId: sheet.sheetId,
      sheetName: sheet.name,
      sheets: session.sheets.map((item) => item.name),
      range: rangeToA1(range),
      requested: rangeToA1(requested),
      truncated,
      rows: readRange(session, sheet.sheetId, range),
    };
  } finally {
    closeSession(session);
  }
}

registerQueryKind(QUERY_KIND_READ_RANGE, handleReadRangeQuery);
