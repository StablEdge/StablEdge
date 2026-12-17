/**
 * 用户输入 → 单元格值的解释规则（编辑器的 xlsx_set_range_values 与保存写入共用一份口径）。
 *
 * 照 Excel 的录入习惯：
 * - `=` 开头是公式（只有一个 `=` 不算公式，按文本存）；
 * - `'` 开头强制文本，存的时候去掉这个单引号（`'001` 存成文本 001）；
 * - TRUE / FALSE（不分大小写）是布尔，`#N/A` 这类是错误值，纯数字是数字；
 * - 空串清值，保留原样式。
 *
 * 旧 op `xlsx_set_cell_value` 不认单引号、布尔和错误值（Agent 已经在用，语义不改），
 * 走 `parseLegacyInput`。
 *
 * 反过来，`inputOfCell` 把一个格子还原成「再输一遍能得到同样结果」的文本，撤销用的反向 op 靠它生成。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { normalizeCellRef } from "./xlsx-write-cell.mjs";
import { columnLabel, escapeXml } from "./xlsx-xml.mjs";

export const INPUT_KIND = Object.freeze({
  EMPTY: "empty",
  FORMULA: "formula",
  NUMBER: "number",
  BOOL: "bool",
  ERROR: "error",
  TEXT: "text",
});

/** 解析后格子的类型（块编码里的 `t`）：数字 / 文本 / 布尔 / 错误 / 空。 */
export const CELL_TYPE = Object.freeze({ NUMBER: "n", STRING: "s", BOOL: "b", ERROR: "e", EMPTY: "" });

export const XLSX_ERROR_VALUES = new Set(["#N/A", "#DIV/0!", "#VALUE!", "#NUM!", "#REF!", "#NAME?", "#NULL!"]);
/** 一次 xlsx_set_range_values 最多改的格数（和复制上限一致，超了说明前端漏了确认）。 */
export const MAX_RANGE_INPUT_CELLS = 2_000_000;

const FORMULA_PREFIX = "=";
const TEXT_PREFIX = "'";
const BOOL_TRUE = "TRUE";
const BOOL_FALSE = "FALSE";
const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const LEGACY_NUMBER_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** 公式里要转大写的部分：单元格 / 区间引用、函数名。字符串字面量和工作表名不动。 */
const FORMULA_UPPER_RE =
  /("(?:[^"]|"")*")|('(?:[^']|'')+'!)|(?<![A-Za-z0-9_.$])(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3})(?![A-Za-z0-9_(!])|([A-Za-z_][A-Za-z0-9_.]*)(?=\s*\()/g;

function canonicalNumber(text) {
  return String(Number(text.trim()));
}

/** 公式正文规范化：引用和函数名转大写（公式引擎只认大写），其余原样。 */
export function normalizeFormulaBody(body) {
  return String(body).replace(FORMULA_UPPER_RE, (match, literal, quotedSheet, ref, fn) => {
    if (literal || quotedSheet) return match;
    return (ref ?? fn ?? match).toUpperCase();
  });
}

/** 编辑器录入口径（xlsx_set_range_values）。 */
export function parseCellInput(raw) {
  const text = String(raw ?? "");
  if (text === "") return { kind: INPUT_KIND.EMPTY };
  if (text.startsWith(TEXT_PREFIX)) return { kind: INPUT_KIND.TEXT, text: text.slice(TEXT_PREFIX.length) };
  if (text.startsWith(FORMULA_PREFIX) && text.trim().length > FORMULA_PREFIX.length) {
    return { kind: INPUT_KIND.FORMULA, formula: normalizeFormulaBody(text.slice(FORMULA_PREFIX.length).trim()) };
  }
  const trimmed = text.trim();
  const upper = trimmed.toUpperCase();
  if (upper === BOOL_TRUE || upper === BOOL_FALSE) return { kind: INPUT_KIND.BOOL, value: upper === BOOL_TRUE };
  if (XLSX_ERROR_VALUES.has(upper)) return { kind: INPUT_KIND.ERROR, code: upper };
  if (NUMBER_RE.test(trimmed) && Number.isFinite(Number(trimmed))) {
    return { kind: INPUT_KIND.NUMBER, text: canonicalNumber(trimmed) };
  }
  return { kind: INPUT_KIND.TEXT, text };
}

/** 旧 op（xlsx_set_cell_value）口径，和 xlsx-write-cell.mjs 的 buildCellXml 一致。 */
export function parseLegacyInput(raw) {
  const text = String(raw ?? "");
  if (text === "") return { kind: INPUT_KIND.EMPTY };
  if (text.startsWith(FORMULA_PREFIX)) return { kind: INPUT_KIND.FORMULA, formula: text.slice(FORMULA_PREFIX.length) };
  if (LEGACY_NUMBER_RE.test(text.trim())) return { kind: INPUT_KIND.NUMBER, text: text.trim() };
  return { kind: INPUT_KIND.TEXT, text };
}

/** 公式 op（xlsx_set_cell_formula）：可带可不带前导 `=`，空公式不合法。 */
export function parseFormulaInput(raw) {
  const text = String(raw ?? "").trim();
  const body = text.startsWith(FORMULA_PREFIX) ? text.slice(FORMULA_PREFIX.length).trim() : text;
  if (!body) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "formula must not be empty");
  return { kind: INPUT_KIND.FORMULA, formula: body };
}

/** 非公式输入的值和类型（公式的值由求值得出，不在这里）。 */
export function valueOfInput(input) {
  switch (input.kind) {
    case INPUT_KIND.NUMBER:
      return { v: input.text, t: CELL_TYPE.NUMBER };
    case INPUT_KIND.BOOL:
      return { v: input.value ? BOOL_TRUE : BOOL_FALSE, t: CELL_TYPE.BOOL };
    case INPUT_KIND.ERROR:
      return { v: input.code, t: CELL_TYPE.ERROR };
    case INPUT_KIND.TEXT:
      return { v: input.text, t: CELL_TYPE.STRING };
    default:
      return { v: "", t: CELL_TYPE.EMPTY };
  }
}

/** 公式结果字符串 → 类型（和 xlsx-write-recalc 的 typedResult 同口径）。 */
export function typeOfResult(result) {
  const text = String(result ?? "");
  if (text === "") return CELL_TYPE.EMPTY;
  if (XLSX_ERROR_VALUES.has(text)) return CELL_TYPE.ERROR;
  if (text === BOOL_TRUE || text === BOOL_FALSE) return CELL_TYPE.BOOL;
  if (LEGACY_NUMBER_RE.test(text)) return CELL_TYPE.NUMBER;
  return CELL_TYPE.STRING;
}

/** 文本按原样再输一遍会被认成别的（数字、公式、布尔、错误、以单引号开头）时，补一个单引号。 */
function textInput(text) {
  if (text === "") return "";
  return parseCellInput(text).kind === INPUT_KIND.TEXT && !text.startsWith(TEXT_PREFIX) ? text : `${TEXT_PREFIX}${text}`;
}

/** 解析后的输入 → 录入文本（parseCellInput 的逆）。 */
export function inputTextOf(input) {
  switch (input.kind) {
    case INPUT_KIND.FORMULA:
      return `${FORMULA_PREFIX}${input.formula}`;
    case INPUT_KIND.TEXT:
      return textInput(input.text);
    default:
      return valueOfInput(input).v;
  }
}

/**
 * 文件里的一个格子（`{ v, t, f }`，可为 null）→ 录入文本。
 * t 认 `n` / `s` / `str` / `inlineStr` / `b` / `e` / 空；布尔的 v 可以是 TRUE/FALSE 或 1/0。
 */
export function inputOfCell(cell) {
  if (!cell) return "";
  if (cell.f) return `${FORMULA_PREFIX}${cell.f}`;
  const v = String(cell.v ?? "");
  if (cell.t === CELL_TYPE.BOOL) return v === "1" || v.toUpperCase() === BOOL_TRUE ? BOOL_TRUE : BOOL_FALSE;
  if (cell.t === CELL_TYPE.ERROR) return v;
  if (cell.t === CELL_TYPE.NUMBER || cell.t === CELL_TYPE.EMPTY || cell.t === undefined) {
    return v === "" || NUMBER_RE.test(v.trim()) ? v : textInput(v);
  }
  return textInput(v);
}

/** "B2:D10" 或 "B2" → 区间（行 1 基、列 0 基）；地址不合法抛 OFFICE_CELL_REF_INVALID。 */
export function parseRange(text) {
  const parts = String(text ?? "").split(":");
  if (parts.length > 2) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.CELL_REF_INVALID, `invalid range: ${text}`);
  }
  const start = normalizeCellRef(parts[0]);
  const end = parts.length === 2 ? normalizeCellRef(parts[1]) : start;
  return {
    minRow: Math.min(start.row, end.row),
    maxRow: Math.max(start.row, end.row),
    minCol: Math.min(start.col, end.col),
    maxCol: Math.max(start.col, end.col),
  };
}

export function rangeText(range) {
  const start = `${columnLabel(range.minCol)}${range.minRow}`;
  const end = `${columnLabel(range.maxCol)}${range.maxRow}`;
  return start === end ? start : `${start}:${end}`;
}

/**
 * 校验 values 尺寸：必须和区间一样大，或者是 1×1（填满整个区间）。不合法抛 OFFICE_OP_INVALID。
 * 返回 `{ height, width, fill }`。
 */
export function checkRangeValues(range, values) {
  const height = range.maxRow - range.minRow + 1;
  const width = range.maxCol - range.minCol + 1;
  if (height * width > MAX_RANGE_INPUT_CELLS) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `range too large: ${height * width} cells`);
  }
  const rows = Array.isArray(values) ? values : [];
  const fill = rows.length === 1 && Array.isArray(rows[0]) && rows[0].length === 1;
  const sized = rows.length === height && rows.every((row) => Array.isArray(row) && row.length === width);
  if (!fill && !sized) {
    throw new OfficeWorkerError(
      OFFICE_WORKER_ERROR.OP_INVALID,
      `values must be ${height}x${width} or 1x1 for range ${rangeText(range)}`,
    );
  }
  return { height, width, fill };
}

/** 逐格产出 `{ r, c, text }`（行优先）；尺寸先经 checkRangeValues 校验。 */
export function* rangeInputCells(range, values) {
  const { height, width, fill } = checkRangeValues(range, values);
  const rows = values;
  for (let dr = 0; dr < height; dr += 1) {
    for (let dc = 0; dc < width; dc += 1) {
      const text = fill ? rows[0][0] : rows[dr][dc];
      yield { r: range.minRow + dr, c: range.minCol + dc, text: String(text ?? "") };
    }
  }
}

/**
 * 解析后的输入 → `<c>` 元素（保存写入用）。style 为原格的样式号（没有传 null）。
 * 空输入且没有样式时返回空串（不留空格子）。公式只写 `<f>`，缓存值由重算补。
 */
export function buildInputCellXml(ref, input, style) {
  const styleAttr = style === null || style === undefined || style === "" ? "" : ` s="${style}"`;
  switch (input.kind) {
    case INPUT_KIND.EMPTY:
      return styleAttr ? `<c r="${ref}"${styleAttr}/>` : "";
    case INPUT_KIND.FORMULA:
      return `<c r="${ref}"${styleAttr}><f>${escapeXml(input.formula)}</f></c>`;
    case INPUT_KIND.NUMBER:
      return `<c r="${ref}"${styleAttr}><v>${input.text}</v></c>`;
    case INPUT_KIND.BOOL:
      return `<c r="${ref}"${styleAttr} t="b"><v>${input.value ? 1 : 0}</v></c>`;
    case INPUT_KIND.ERROR:
      return `<c r="${ref}"${styleAttr} t="e"><v>${escapeXml(input.code)}</v></c>`;
    default:
      return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(input.text)}</t></is></c>`;
  }
}
