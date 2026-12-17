/**
 * 会话查找 query（设计附录 A.1 的 `find`，批 3）。在 xlsx-session-query-kinds.mjs 里 import 本文件即登记。
 *
 * 入参：{ kind:"find", sheetId|null, range: XlsxRange|null, text, matchCase, wholeCell, lookIn:"values"|"formulas", limit }
 *   sheetId=null 查整个工作簿（按工作表顺序，跳过隐藏和深度隐藏的表，和 Excel 一致）；range 是 0 基闭区间，只在给了 sheetId 时生效。
 * 返回：{ hits: [{ sheetId, r, c }], total, truncated }，r / c 从 0 开始，按工作表 → 行 → 列排序（Excel「按行」）。
 *   命中数到 limit 就停：total = hits.length，还有更多时 truncated = true（前端显示「999+」由它自己截）。
 *
 * 比对对象（和 Excel 一样）：
 *   lookIn=values   → 显示值 v（已套数字格式，草稿已覆盖）；
 *   lookIn=formulas → 有公式比 "=" + f，没有公式比编辑原值 e（没有 e 就是 v）。
 *   单元格内图片不参与。不支持 Excel 的通配符 * ? ~，按字面匹配。
 * 遍历走 readRange（稀疏行，含草稿里新增的格），按 BLOCK_ROWS 行一段，命中够数就停，不扫全表。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { BLOCK_ROWS } from "./xlsx-session-constants.mjs";
import { registerQueryKind } from "./xlsx-session-query.mjs";
import { readRange, sheetData } from "./xlsx-session-sheet.mjs";

export const FIND_DEFAULT_LIMIT = 1000;
export const FIND_MAX_LIMIT = 10000;
/** Excel 查找框最多 255 个字符。 */
export const FIND_MAX_TEXT = 255;

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `find: ${message}`);
}

/** 校验并补默认值；非法入参抛 OFFICE_OP_INVALID。 */
export function normalizeFindQuery(query) {
  const text = query?.text;
  if (typeof text !== "string") throw invalid("text must be a string");
  if (text.length > FIND_MAX_TEXT) throw invalid(`text longer than ${FIND_MAX_TEXT}`);
  const lookIn = query.lookIn ?? "values";
  if (lookIn !== "values" && lookIn !== "formulas") throw invalid(`unknown lookIn ${lookIn}`);
  const rawLimit = query.limit ?? FIND_DEFAULT_LIMIT;
  if (!Number.isInteger(rawLimit) || rawLimit < 1) throw invalid("limit must be a positive integer");
  const range = query.range ?? null;
  if (range) {
    const ok = ["r0", "c0", "r1", "c1"].every((k) => Number.isInteger(range[k]) && range[k] >= 0);
    if (!ok || range.r0 > range.r1 || range.c0 > range.c1) throw invalid("range must be a normalized 0-based XlsxRange");
    if (query.sheetId == null) throw invalid("range needs a sheetId");
  }
  return {
    sheetId: query.sheetId ?? null,
    range,
    text,
    matchCase: query.matchCase === true,
    wholeCell: query.wholeCell === true,
    lookIn,
    limit: Math.min(rawLimit, FIND_MAX_LIMIT),
  };
}

/** 不换行空格（U+00A0、U+202F）当普通空格，长度不变；和前端 officeFindMatch.ts 的 normalizeQuery / prepareHaystack 同一口径。 */
const NBSP_RE = /[\u00a0\u202f]/g;
export function normalizeSpaces(text) {
  return text.replace(NBSP_RE, " ");
}

/** 生成「这一格的文字是否命中」的判定函数。 */
export function makeCellMatcher({ text, matchCase, wholeCell }) {
  const plain = normalizeSpaces(text);
  const needle = matchCase ? plain : plain.toLowerCase();
  return (hay) => {
    const spaced = normalizeSpaces(hay);
    const s = matchCase ? spaced : spaced.toLowerCase();
    return wholeCell ? s === needle : s.includes(needle);
  };
}

/** 一格参与比对的文字；不参与（图片、空）返回 null。 */
export function cellSearchText(cell, lookIn) {
  if (!cell || cell.t === "img") return null;
  if (lookIn === "formulas" && cell.f) return `=${cell.f}`;
  const text = lookIn === "formulas" ? (cell.e ?? cell.v) : cell.v;
  return typeof text === "string" && text !== "" ? text : null;
}

/** 在已按行排好的稀疏行里找；hits 满 cap 返回 true（调用方停）。纯函数，测试直接调。 */
export function collectHits(rows, sheetId, matches, lookIn, hits, cap) {
  for (const row of rows) {
    const cells = [...row.cells].sort((a, b) => a.c - b.c);
    for (const cell of cells) {
      const hay = cellSearchText(cell, lookIn);
      if (hay === null || !matches(hay)) continue;
      hits.push({ sheetId, r: row.r, c: cell.c });
      if (hits.length >= cap) return true;
    }
  }
  return false;
}

function sheetsToSearch(session, sheetId) {
  if (sheetId == null) {
    return session.sheets.filter((sheet) => (sheet.visibility ?? "visible") === "visible").map((sheet) => sheet.sheetId);
  }
  if (!session.sheets.some((sheet) => sheet.sheetId === sheetId)) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `find: no sheet ${sheetId}`);
  }
  return [sheetId];
}

/**
 * 一张表要扫的范围（0 基闭区间）；没有可扫的格返回 null。
 * sheetData 的 maxRow / maxCol 是最后一个下标（含草稿里新写的格），空表为 -1。
 * 选区可能是整列（r1 = rowCount − 1），按 maxRow / maxCol 截掉用不到的尾巴，省得空读。
 */
export function scanBounds(data, range) {
  const r1 = Math.min(range ? range.r1 : Infinity, data.maxRow);
  const c1 = Math.min(range ? range.c1 : Infinity, data.maxCol);
  const r0 = range ? range.r0 : 0;
  const c0 = range ? range.c0 : 0;
  return r1 < r0 || c1 < c0 ? null : { r0, c0, r1, c1 };
}

export function findInSession(session, query) {
  const q = normalizeFindQuery(query);
  const hits = [];
  if (q.text === "") return { hits, total: 0, truncated: false };
  const matches = makeCellMatcher(q);
  const cap = q.limit + 1; // 多数一个，判断 truncated
  for (const sheetId of sheetsToSearch(session, q.sheetId)) {
    const b = scanBounds(sheetData(session, sheetId), q.range);
    if (!b) continue;
    for (let r0 = b.r0; r0 <= b.r1; r0 += BLOCK_ROWS) {
      const part = { r0, c0: b.c0, r1: Math.min(b.r1, r0 + BLOCK_ROWS - 1), c1: b.c1 };
      const rows = [...readRange(session, sheetId, part)].sort((a, b2) => a.r - b2.r);
      if (collectHits(rows, sheetId, matches, q.lookIn, hits, cap)) {
        const truncated = hits.length > q.limit;
        if (truncated) hits.length = q.limit;
        return { hits, total: hits.length, truncated };
      }
    }
  }
  return { hits, total: hits.length, truncated: false };
}

registerQueryKind("find", findInSession);
