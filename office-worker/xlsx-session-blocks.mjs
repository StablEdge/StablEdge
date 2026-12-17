/**
 * 块读取和格子编码（设计附录 A.1 readBlocks、A.1b encodeCell）。
 * encodeCell 是 readBlocks 和批 2 补丁共用的唯一编码：BaseCell → XlsxBlockCell（不含 c）。
 *
 * 数值格按样式的 numberFormat 套格式（xlsx-number-format.mjs）：日期格式 t = "d"，套了格式且和原文不同时给 e。
 * 条件格式命中（cf）由批 2 的 xlsx-session-cf.mjs 算（0.4.5.x），这里只调一行。
 */

import { cfHitsForBlock } from "./xlsx-session-cf.mjs";
import { BLOCK_COLS, BLOCK_ROWS } from "./xlsx-session-constants.mjs";
import { readRange } from "./xlsx-session-sheet.mjs";
import { createUncachedEvaluator } from "./xlsx-session-uncached.mjs";
import { formatNumber, isDateFormat } from "./xlsx-number-format.mjs";

const BOOL_TRUE = "TRUE";
const BOOL_FALSE = "FALSE";
const TRUTHY = new Set([true, 1, "1", BOOL_TRUE, "true"]);
/** Excel 数值精度：15 位有效数字。 */
const SIGNIFICANT_DIGITS = 15;

/** BaseCell.t → XlsxBlockCell.t；"str"（公式文本结果）和 ""（无类型）都按文本。 */
const CELL_TYPE = Object.freeze({ n: "n", s: "s", str: "s", b: "b", e: "e", "": "s" });

/**
 * @param {object} _session
 * @param {string} _sheetId
 * @param {{ v: unknown, t: string, f: string|null, s: number }} base
 * @returns {{ s: number, t: string, v: string, e?: string, n?: number, f?: string, img?: string }}
 */
export function encodeCell(session, _sheetId, base) {
  const t = CELL_TYPE[base.t] ?? "s";
  const out = { s: base.s ?? 0, t, v: base.v == null ? "" : String(base.v) };
  if (t === "n") encodeNumber(out, session?.styles?.[out.s]?.numberFormat);
  else if (t === "b") {
    const truthy = TRUTHY.has(base.v);
    out.v = truthy ? BOOL_TRUE : BOOL_FALSE;
    out.n = truthy ? 1 : 0;
  }
  if (base.f) out.f = base.f;
  return out;
}

/** 数值格：n = 数值；有格式时 v = 套格式后的文本、e = 原文；日期格式 t = "d"。 */
function encodeNumber(out, code) {
  if (out.v.trim() === "") return;
  const n = Number(out.v);
  if (!Number.isFinite(n)) return;
  out.n = n;
  // 文件里的浮点原文常带尾差（0.30000000000000004），按 Excel 的 15 位有效数字收一下
  const plain = String(Number(n.toPrecision(SIGNIFICANT_DIGITS)));
  const shown = formatNumber(n, code) ?? plain;
  out.v = shown;
  if (plain !== shown) out.e = plain;
  if (isDateFormat(code)) out.t = "d";
}

/** 块 key 的字符串形式（派生缓存和日志用）：`${sheetId}:${br}:${bc}`。 */
export function blockCacheKey(key) {
  return `${key.sheetId}:${key.br}:${key.bc}`;
}

/** 块覆盖的闭区间（0 基）。 */
export function blockBounds(key) {
  const r0 = key.br * BLOCK_ROWS;
  const c0 = key.bc * BLOCK_COLS;
  return { r0, r1: r0 + BLOCK_ROWS - 1, c0, c1: c0 + BLOCK_COLS - 1 };
}

/** 入口已 ensure 过各块的表。每块取块内的格（含草稿），块的 rev = 会话当前 rev。无缓存值公式的现算记忆各块共用。 */
export function readBlocks(session, keys) {
  const uncached = createUncachedEvaluator(session);
  const blocks = keys.map((key) => {
    const { r0, r1, c0, c1 } = blockBounds(key);
    return { key, rev: session.rev, rows: readRange(session, key.sheetId, { r0, r1, c0, c1 }, uncached), cf: cfHitsForBlock(session, key.sheetId, { r0, r1, c0, c1 }) };
  });
  return { rev: session.rev, blocks };
}
