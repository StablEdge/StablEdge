/**
 * 引用平移：插删行列、工作表改名、整行搬动（排序）时，公式和区域地址怎么跟着变。
 * Agent 的 apply_changes 和编辑器的人工操作都走这一份实现（批 3 设计 13.1）。
 *
 * 结构变化 `change = { sheet, axis: "row"|"col", mode: "insert"|"delete", start, count }`：
 * - `sheet` 是被改的工作表名；行列位置**都按 1 基**（列 A = 1），`start` 是插入点 / 删除起点。
 * - 插入：位置 ≥ start 的整体后移 count；区间跨过插入点时被撑大（插在区间首行算整体后移）。
 * - 删除：落在 [start, start+count-1] 里的单格引用变 `#REF!`；区间被删掉一部分时收缩，全被删掉变 `#REF!`。
 * - 绝对引用（$）同样平移（结构变化不看 $，只有复制 / 排序搬动才看）。
 * - 整列引用（A:C）不受插删行影响，整行引用（3:5）不受插删列影响。
 * - 外部工作簿引用（[1]Sheet1!A1）和三维引用（Sheet1:Sheet3!A1）原样保留。
 */

import { columnIndex, columnLabel } from "./xlsx-xml.mjs";

export const REF_AXIS = Object.freeze({ ROW: "row", COL: "col" });
export const REF_CHANGE = Object.freeze({ INSERT: "insert", DELETE: "delete" });
export const REF_ERROR = "#REF!";
export const MAX_ROW = 1048576;
export const MAX_COL = 16384;

const SHEET_NAME_PART = "(?:'(?:[^']|'')+'|[A-Za-z_\\u0080-\\uFFFF][\\w.\\u0080-\\uFFFF]*)";
const CELL_PART = "(\\$?)([A-Za-z]{1,3})(\\$?)(\\d{1,7})";
/** 在公式当前位置（sticky）试匹配：可选表名前缀 + 单格 / 区间 / 整列 / 整行 / #REF!。 */
const REF_AT_RE = new RegExp(
  `(?:(${SHEET_NAME_PART}(?::${SHEET_NAME_PART})?)!)?` +
    `(?:${CELL_PART}(?::${CELL_PART})?` +
    "|(\\$?)([A-Za-z]{1,3}):(\\$?)([A-Za-z]{1,3})" +
    "|(\\$?)(\\d{1,7}):(\\$?)(\\d{1,7})" +
    "|(#REF!))" +
    "(?![\\w(.!\\[\\u0080-\\uFFFF])",
  "y",
);
/** 前一个字符是这些时，当前位置不可能是引用的开头（标识符中间、表名之后、$ 之后）。 */
const NOT_REF_START_RE = /[\w.$!'\u0080-\uFFFF]/;
const PLAIN_SHEET_NAME_RE = /^[A-Za-z_\u4e00-\u9fff][\w.\u4e00-\u9fff]*$/;
const CELL_LIKE_NAME_RE = /^(?:[A-Za-z]{1,3}\d+|R\d*C\d*|TRUE|FALSE)$/i;
const RANGE_TEXT_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?::(\$?)([A-Za-z]{1,3})(\$?)(\d+))?$/;

/** 公式里的表名前缀 → 表名（去引号、'' 还原）。 */
export function unquoteSheetName(prefix) {
  const text = String(prefix);
  return text.startsWith("'") && text.endsWith("'") ? text.slice(1, -1).replaceAll("''", "'") : text;
}

/** 表名 → 公式里的前缀写法：含空格、符号或长得像单元格地址时加单引号。 */
export function quoteSheetName(name) {
  const text = String(name);
  if (PLAIN_SHEET_NAME_RE.test(text) && !CELL_LIKE_NAME_RE.test(text)) return text;
  return `'${text.replaceAll("'", "''")}'`;
}

function endOfQuoted(text, start, quote) {
  for (let i = start + 1; i < text.length; i += 1) {
    if (text[i] !== quote) continue;
    if (text[i + 1] === quote) i += 1;
    else return i + 1;
  }
  return text.length;
}

function endOfBracket(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === "[") depth += 1;
    else if (text[i] === "]" && (depth -= 1) === 0) return i + 1;
  }
  return text.length;
}

function parseRefMatch(m) {
  const prefix = m[1] ?? null;
  const base = { prefix, sheet: prefix && !prefix.includes(":") ? unquoteSheetName(prefix) : null };
  if (prefix?.includes(":")) return { ...base, kind: "3d" };
  if (m[18]) return { ...base, kind: "error" };
  if (m[3] !== undefined) {
    const from = { colAbs: m[2], col: columnIndex(m[3]) + 1, rowAbs: m[4], row: Number(m[5]) };
    if (m[7] === undefined) return { ...base, kind: "cell", from, to: null };
    const to = { colAbs: m[6], col: columnIndex(m[7]) + 1, rowAbs: m[8], row: Number(m[9]) };
    return { ...base, kind: "cell", from, to };
  }
  if (m[11] !== undefined) {
    const from = { colAbs: m[10], col: columnIndex(m[11]) + 1 };
    return { ...base, kind: "cols", from, to: { colAbs: m[12], col: columnIndex(m[13]) + 1 } };
  }
  return { ...base, kind: "rows", from: { rowAbs: m[14], row: Number(m[15]) }, to: { rowAbs: m[16], row: Number(m[17]) } };
}

function inBounds(ref) {
  const points = ref.to ? [ref.from, ref.to] : [ref.from];
  const ok = (value, max) => value === undefined || (value >= 1 && value <= max);
  return points.every((p) => ok(p.row, MAX_ROW) && ok(p.col, MAX_COL));
}

function errorText(ref) {
  return `${ref.prefix ? `${ref.prefix}!` : ""}${REF_ERROR}`;
}

function pointText(p) {
  const col = p.col === undefined ? "" : `${p.colAbs}${columnLabel(p.col - 1)}`;
  const row = p.row === undefined ? "" : `${p.rowAbs}${p.row}`;
  return `${col}${row}`;
}

/** 引用对象 → 不带前缀的地址文本（A1 / A1:B2 / A:C / 3:5）。 */
export function refBodyText(ref) {
  if (ref.kind === "error") return REF_ERROR;
  return ref.to ? `${pointText(ref.from)}:${pointText(ref.to)}` : pointText(ref.from);
}

/**
 * 逐个访问公式里的引用：`visit(ref, external)` 返回新的引用对象、字符串（整段替换，含前缀）
 * 或 undefined（原样保留）。字符串字面量、结构化引用和外部工作簿的方括号不进访问。
 */
export function mapFormulaRefs(formula, visit) {
  const text = String(formula ?? "");
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const end = endOfQuoted(text, i, '"');
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "[") {
      const end = endOfBracket(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    const prev = i > 0 ? text[i - 1] : "";
    if (!prev || !NOT_REF_START_RE.test(prev) || prev === "]") {
      REF_AT_RE.lastIndex = i;
      const m = REF_AT_RE.exec(text);
      if (m) {
        out += renderVisited(m, prev === "]", visit);
        i += m[0].length;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function renderVisited(m, external, visit) {
  const ref = parseRefMatch(m);
  if (ref.kind === "3d" || (ref.kind !== "error" && !inBounds(ref))) return m[0];
  const next = visit(ref, external);
  if (next === undefined) return m[0];
  if (typeof next === "string") return next;
  const prefix = next.prefix ? `${next.prefix}!` : "";
  return `${prefix}${refBodyText(next)}`;
}

function changeEnd(change) {
  return change.start + change.count - 1;
}

/** 单个位置的平移；删除时落在被删区间里返回 null。插入后越过表格上限也返回 null。 */
export function shiftIndex(pos, change, max = change.axis === REF_AXIS.ROW ? MAX_ROW : MAX_COL) {
  if (change.mode === REF_CHANGE.INSERT) {
    if (pos < change.start) return pos;
    return pos + change.count <= max ? pos + change.count : null;
  }
  if (pos < change.start) return pos;
  return pos > changeEnd(change) ? pos - change.count : null;
}

/** 区间 [a, b] 的平移：插入点在区间内部时撑大；删除时收缩，全被删掉返回 null。 */
export function shiftSpan(a, b, change, max = change.axis === REF_AXIS.ROW ? MAX_ROW : MAX_COL) {
  if (change.mode === REF_CHANGE.INSERT) {
    if (b < change.start) return [a, b];
    if (a >= change.start) {
      if (a + change.count > max) return null;
      return [a + change.count, Math.min(b + change.count, max)];
    }
    return [a, Math.min(b + change.count, max)];
  }
  const end = changeEnd(change);
  if (b < change.start) return [a, b];
  if (a > end) return [a - change.count, b - change.count];
  if (a >= change.start && b <= end) return null;
  const nextA = a < change.start ? a : change.start;
  const nextB = b > end ? b - change.count : change.start - 1;
  return [nextA, nextB];
}

function shiftAxis(ref, change) {
  const key = change.axis === REF_AXIS.ROW ? "row" : "col";
  if (ref.from[key] === undefined) return ref;
  if (!ref.to) {
    const pos = shiftIndex(ref.from[key], change);
    return pos === null ? null : { ...ref, from: { ...ref.from, [key]: pos } };
  }
  const span = shiftSpan(Math.min(ref.from[key], ref.to[key]), Math.max(ref.from[key], ref.to[key]), change);
  if (!span) return null;
  return { ...ref, from: { ...ref.from, [key]: span[0] }, to: { ...ref.to, [key]: span[1] } };
}

/** 一个引用（已确定指向被改的表）按结构变化平移；整体失效返回 null。 */
export function shiftRef(ref, change) {
  if (ref.kind === "error") return ref;
  return shiftAxis(ref, change);
}

function sameSheet(a, b) {
  return String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
}

/**
 * 公式随结构变化平移。`hostSheet` 是公式所在的表（不带前缀的引用指向它；定义名称、图表等
 * 没有所在表时传 null），只有指向 `change.sheet` 的引用才动。失效的引用写成 `#REF!`（保留前缀）。
 */
export function shiftFormulaForChange(formula, hostSheet, change) {
  return mapFormulaRefs(formula, (ref, external) => {
    if (external || ref.kind === "error") return undefined;
    const target = ref.sheet ?? hostSheet;
    if (target === null || !sameSheet(target, change.sheet)) return undefined;
    const next = shiftRef(ref, change);
    if (!next) return errorText(ref);
    return refBodyText(next) === refBodyText(ref) ? undefined : next;
  });
}

/** 改名：公式里引用 `oldName` 的前缀换成 `newName`（按需加引号），其余不动。 */
export function renameSheetInFormula(formula, oldName, newName) {
  return mapFormulaRefs(formula, (ref, external) => {
    if (external || !ref.sheet || !sameSheet(ref.sheet, oldName)) return undefined;
    return { ...ref, prefix: quoteSheetName(newName) };
  });
}

/**
 * 整块搬动（排序、复制）：相对引用按 (dRow, dCol) 偏移，带 $ 的不动，与 Excel 复制公式一致。
 * 偏移后越界的引用写成 `#REF!`。
 */
export function translateFormula(formula, dRow, dCol) {
  if (!dRow && !dCol) return String(formula ?? "");
  return mapFormulaRefs(formula, (ref, external) => {
    if (external || ref.kind === "error") return undefined;
    const move = (p) => ({
      ...p,
      ...(p.row !== undefined && !p.rowAbs ? { row: p.row + dRow } : {}),
      ...(p.col !== undefined && !p.colAbs ? { col: p.col + dCol } : {}),
    });
    const next = { ...ref, from: move(ref.from), to: ref.to ? move(ref.to) : null };
    return inBounds(next) ? next : errorText(ref);
  });
}

/** 解析不带前缀的单格 / 区间地址（A1、$A$1:B9）；不是地址返回 null。位置 1 基。 */
export function parseRangeText(text) {
  const m = String(text ?? "").trim().match(RANGE_TEXT_RE);
  if (!m) return null;
  const from = { colAbs: m[1], col: columnIndex(m[2]) + 1, rowAbs: m[3], row: Number(m[4]) };
  const to = m[6] === undefined ? null : { colAbs: m[5], col: columnIndex(m[6]) + 1, rowAbs: m[7], row: Number(m[8]) };
  return { prefix: null, sheet: null, kind: "cell", from, to };
}

/** 单个区域地址（合并区、筛选区、表格范围、单元格 r 属性）平移；整体被删返回 null，不是地址原样返回。 */
export function shiftRangeText(text, change) {
  const ref = parseRangeText(text);
  if (!ref) return text;
  const next = shiftRef(ref, change);
  return next ? refBodyText(next) : null;
}

/** 空格分隔的多区域（sqref）平移；被删掉的区域去掉，全没了返回 ""。 */
export function shiftSqref(sqref, change) {
  return String(sqref ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => shiftRangeText(part, change))
    .filter((part) => part !== null)
    .join(" ");
}
