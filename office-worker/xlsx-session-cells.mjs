/**
 * 表 XML 的格子读取（设计附录 A.1b 的 BaseCell）：按行索引切出一行，解析成 BaseCell；
 * 共享串表、共享公式母式按会话懒建。
 *
 * BaseCell = { v, t: "n"|"s"|"b"|"e"|"str"|"", f: string|null, s: number }
 *   v：文本 / 数字原文；布尔为 "TRUE" / "FALSE"（和批 2 草稿同一口径）；公式格为缓存值。
 *   f：公式文本，不带 "="；共享公式的子格已按母式平移展开。
 */

import { translateFormula } from "./xlsx-ref-shift.mjs";
import { readPart } from "./xlsx-session-core.mjs";
import { lowerBound, rowEndAt, sheetRowIndex, windowReader } from "./xlsx-session-rows.mjs";
import { sheetSource } from "./xlsx-session-source.mjs";
import { SHARED_STRINGS_PATH, attr, decodeXml, parseSharedStringsXml, splitCellRef, tagRe } from "./xlsx-xml.mjs";

const CELL_RE = tagRe("c", "g");
const CELL_OPEN_RE = /^<c\b[^>]*?\/?>/;
const VALUE_RE = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/;
const INLINE_TEXT_RE = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
const FORMULA_RE = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/;
const SHARED_FORMULA = Buffer.from('t="shared"');
const BOOL_TRUE = "TRUE";
const BOOL_FALSE = "FALSE";
/** 最近解析过的行缓存多少行（baseCell 随机取格用）。 */
const ROW_CACHE_LIMIT = 512;

/** 会话的共享串表（懒建，styles / sharedStrings 被替换时由 core 作废）。 */
export function sharedStrings(session) {
  if (!session.derived.sharedStrings) {
    const part = readPart(session, SHARED_STRINGS_PATH);
    session.derived.sharedStrings = part ? parseSharedStringsXml(part.toString("utf8")) : [];
  }
  return session.derived.sharedStrings;
}

function formulaText(cellXml) {
  const match = cellXml.match(FORMULA_RE);
  if (!match) return null;
  return { attrs: match[1] ?? "", text: match[2] ? decodeXml(match[2]) : "" };
}

/** 一格 XML → BaseCell。masters 是本表共享公式母式（si → { f, r, c }）。 */
function toBaseCell(cellXml, open, r, c, ctx) {
  const type = attr(open, "t");
  const s = Number(attr(open, "s")) || 0;
  const raw = cellXml.match(VALUE_RE)?.[1];
  const formula = formulaText(cellXml);
  let f = formula?.text || null;
  if (formula && !f && attr(formula.attrs, "t") === "shared") {
    const master = ctx.masters().get(attr(formula.attrs, "si"));
    f = master ? translateFormula(master.f, r - master.r, c - master.c) : null;
  }
  if (type === "s") return { v: ctx.strings()[Number(raw)] ?? "", t: "s", f, s };
  if (type === "inlineStr") {
    const text = [...cellXml.matchAll(INLINE_TEXT_RE)].map((m) => decodeXml(m[1] ?? "")).join("");
    return { v: text, t: "s", f, s };
  }
  if (type === "b") return { v: raw === "1" || raw === "true" ? BOOL_TRUE : BOOL_FALSE, t: "b", f, s };
  if (type === "e") return { v: decodeXml(raw ?? ""), t: "e", f, s };
  if (type === "str" || type === "d") return { v: decodeXml(raw ?? ""), t: type === "str" ? "str" : "s", f, s };
  if (raw === undefined) return { v: "", t: "", f, s };
  return { v: decodeXml(raw), t: "n", f, s };
}

/** 一行 XML → [{ c, base }]，按列号升序。row 是 0 基行号。 */
export function parseRowCells(rowXml, row, ctx) {
  const out = [];
  let nextCol = 0;
  for (const match of rowXml.matchAll(CELL_RE)) {
    const xml = match[0];
    const open = xml.match(CELL_OPEN_RE)?.[0] ?? "<c>";
    const col = splitCellRef(attr(open, "r"))?.col ?? nextCol;
    nextCol = col + 1;
    out.push({ c: col, base: toBaseCell(xml, open, row, col, ctx) });
  }
  return out;
}

/**
 * 本表共享公式母式（si → { f, r, c }，行列 0 基）：顺着行索引按窗口扫一遍，
 * 只把含 `t="shared"` 的行转成字符串，其中带 ref 和正文的 `<f>` 是母式。
 */
function scanSharedMasters(source, index) {
  const masters = new Map();
  const reader = windowReader(source);
  for (let i = 0; i < index.rows.length; i += 1) {
    const bytes = reader.get(index.offsets[i], rowEndAt(index, i));
    if (bytes.indexOf(SHARED_FORMULA) === -1) continue;
    let nextCol = 0;
    for (const match of bytes.toString("utf8").matchAll(CELL_RE)) {
      const open = match[0].match(CELL_OPEN_RE)?.[0] ?? "";
      const col = splitCellRef(attr(open, "r"))?.col ?? nextCol;
      nextCol = col + 1;
      const formula = match[0].match(FORMULA_RE);
      if (formula?.[2] && attr(formula[1], "t") === "shared" && attr(formula[1], "ref")) {
        masters.set(attr(formula[1], "si"), { f: decodeXml(formula[2]), r: index.rows[i], c: col });
      }
    }
  }
  return masters;
}

/** 读格子用的上下文：共享串、共享公式母式都懒取。 */
export function cellContext(session, sheetId) {
  const index = sheetRowIndex(session, sheetId);
  return {
    index,
    strings: () => sharedStrings(session),
    masters: () => (index.sharedMasters ??= scanSharedMasters(sheetSource(session, sheetId), index)),
  };
}

/** 行号在 [r0, r1] 里的行：yield { r, cells: [{ c, base }] }（只解析这些行）。 */
export function* fileRows(session, sheetId, r0, r1) {
  const ctx = cellContext(session, sheetId);
  const { index } = ctx;
  const first = lowerBound(index, r0);
  const last = lowerBound(index, r1 + 1) - 1;
  if (last < first) return;
  const reader = windowReader(sheetSource(session, sheetId), index.ends ? index.dataEnd : rowEndAt(index, last));
  for (let i = first; i <= last; i += 1) {
    const xml = reader.get(index.offsets[i], rowEndAt(index, i)).toString("utf8");
    yield { r: index.rows[i], cells: parseRowCells(xml, index.rows[i], ctx) };
  }
}

/** 随机取一格（baseCell）：按行缓存解析结果。 */
export function rowCellLookup(session, sheetId) {
  const cache = new Map();
  return (r, c) => {
    let cells = cache.get(r);
    if (!cells) {
      cells = new Map();
      for (const row of fileRows(session, sheetId, r, r)) for (const cell of row.cells) cells.set(cell.c, cell.base);
      if (cache.size >= ROW_CACHE_LIMIT) cache.delete(cache.keys().next().value);
      cache.set(r, cells);
    }
    return cells.get(c) ?? null;
  };
}
