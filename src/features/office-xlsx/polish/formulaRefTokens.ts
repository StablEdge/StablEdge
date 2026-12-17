import { columnIndex, columnLabel } from "../model/xlsxModel";
import {
  XLSX_MAX_COL_INDEX,
  XLSX_MAX_ROW_INDEX,
  XLSX_RANGE_SEPARATOR,
  XLSX_REF_COLOR_COUNT,
  XLSX_REF_COLOR_VAR_PREFIX,
  XLSX_SHEET_QUOTE,
  XLSX_SHEET_SEPARATOR,
  XLSX_STRING_QUOTE,
} from "./constants";
import type { XlsxRangeLike } from "./rangeTypes";

/**
 * 公式里的引用切词，给引用着色（编辑框、编辑栏、表格上的同色框）和点选模式用。
 * 只认 A1 写法：A1、$A$1、A1:B2、A:C、2:5，可带 Sheet1! / 'My Sheet'! 前缀。
 * 字符串常量、结构化引用（Table1[Col]）、外部工作簿引用（[Book]Sheet!A1）、函数名（LOG10(）不算引用。
 */

export type XlsxFormulaRefKind = "cell" | "area" | "cols" | "rows";

export type XlsxFormulaRefToken = {
  /** 在公式文本里的位置，[start, end)，含表名前缀 */
  start: number;
  end: number;
  text: string;
  /** 去掉引号和转义后的表名；没写表名为 null（指当前表） */
  sheetName: string | null;
  kind: XlsxFormulaRefKind;
  /** 0 基闭区间；整列 / 整行展开到表格上限 */
  range: XlsxRangeLike;
  /** 0 ～ XLSX_REF_COLOR_COUNT-1；同一个引用（忽略 $ 和大小写）同色，按第一次出现的顺序循环 */
  colorIndex: number;
};

const CELL_RE = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})/;
const COLS_RE = /^\$?([A-Za-z]{1,3}):\$?([A-Za-z]{1,3})/;
const ROWS_RE = /^\$?(\d{1,7}):\$?(\d{1,7})/;
const IDENT_CHAR_RE = /[A-Za-z0-9_.$\u00C0-\uFFFF]/;
const SHEET_PREFIX_RE = /^([A-Za-z0-9_.\u00C0-\uFFFF]+)!/;
const BRACKET_OPEN = "[";
const BRACKET_CLOSE = "]";
const FUNCTION_CALL = "(";

type RefBody = { length: number; kind: XlsxFormulaRefKind; range: XlsxRangeLike; key: string };

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && IDENT_CHAR_RE.test(ch);
}

function rowFromText(text: string): number | null {
  const row = Number(text) - 1;
  return row >= 0 && row <= XLSX_MAX_ROW_INDEX ? row : null;
}

function colFromText(text: string): number | null {
  const col = columnIndex(text);
  return col >= 0 && col <= XLSX_MAX_COL_INDEX ? col : null;
}

function cellAt(text: string): { length: number; row: number; col: number } | null {
  const m = CELL_RE.exec(text);
  if (!m) return null;
  const col = colFromText(m[1] ?? "");
  const row = rowFromText(m[2] ?? "");
  return col === null || row === null ? null : { length: m[0].length, row, col };
}

/** 从 text 开头读一个引用主体（不含表名）。读不出、或后面紧跟标识符字符 / ( / ! 时返回 null。 */
function readRefBody(text: string): RefBody | null {
  const body = readRefBodyLoose(text);
  if (!body) return null;
  const next = text[body.length];
  if (isIdentChar(next) || next === FUNCTION_CALL || next === XLSX_SHEET_SEPARATOR) return null;
  return body;
}

function readRefBodyLoose(text: string): RefBody | null {
  const first = cellAt(text);
  if (first) {
    if (text[first.length] === XLSX_RANGE_SEPARATOR) {
      const second = cellAt(text.slice(first.length + 1));
      if (second) {
        const range = {
          r0: Math.min(first.row, second.row),
          c0: Math.min(first.col, second.col),
          r1: Math.max(first.row, second.row),
          c1: Math.max(first.col, second.col),
        };
        return {
          length: first.length + 1 + second.length,
          kind: "area",
          range,
          key: areaKey(range),
        };
      }
    }
    const range = { r0: first.row, c0: first.col, r1: first.row, c1: first.col };
    return { length: first.length, kind: "cell", range, key: areaKey(range) };
  }
  const cols = COLS_RE.exec(text);
  if (cols) {
    const a = colFromText(cols[1] ?? "");
    const b = colFromText(cols[2] ?? "");
    if (a === null || b === null) return null;
    const range = { r0: 0, c0: Math.min(a, b), r1: XLSX_MAX_ROW_INDEX, c1: Math.max(a, b) };
    return { length: cols[0].length, kind: "cols", range, key: areaKey(range) };
  }
  const rows = ROWS_RE.exec(text);
  if (rows) {
    const a = rowFromText(rows[1] ?? "");
    const b = rowFromText(rows[2] ?? "");
    if (a === null || b === null) return null;
    const range = { r0: Math.min(a, b), c0: 0, r1: Math.max(a, b), c1: XLSX_MAX_COL_INDEX };
    return { length: rows[0].length, kind: "rows", range, key: areaKey(range) };
  }
  return null;
}

function areaKey(range: XlsxRangeLike): string {
  return `${range.r0},${range.c0},${range.r1},${range.c1}`;
}

/** 跳过从 i 开始的带引号片段（"..." 或 '...'，引号成对表示转义），返回结束引号后的位置。 */
function skipQuoted(text: string, i: number, quote: string): number {
  let j = i + 1;
  while (j < text.length) {
    if (text[j] === quote) {
      if (text[j + 1] === quote) {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j += 1;
  }
  return text.length;
}

function skipBrackets(text: string, i: number): number {
  let depth = 0;
  let j = i;
  while (j < text.length) {
    if (text[j] === BRACKET_OPEN) depth += 1;
    else if (text[j] === BRACKET_CLOSE) {
      depth -= 1;
      if (depth === 0) return j + 1;
    }
    j += 1;
  }
  return text.length;
}

function skipIdentifier(text: string, i: number): number {
  let j = i;
  while (j < text.length && isIdentChar(text[j])) j += 1;
  return Math.max(j, i + 1);
}

/** 把公式里的引用切出来。formula 可以带也可以不带开头的 =。 */
export function tokenizeFormulaRefs(formula: string): XlsxFormulaRefToken[] {
  const found: Omit<XlsxFormulaRefToken, "colorIndex">[] = [];
  const keys: string[] = [];
  let i = 0;
  let afterExternal = -1;
  while (i < formula.length) {
    const ch = formula[i] ?? "";
    if (ch === XLSX_STRING_QUOTE) {
      i = skipQuoted(formula, i, XLSX_STRING_QUOTE);
      continue;
    }
    if (ch === BRACKET_OPEN) {
      i = skipBrackets(formula, i);
      afterExternal = i;
      continue;
    }
    const external = i === afterExternal;
    if (ch === XLSX_SHEET_QUOTE) {
      const close = skipQuoted(formula, i, XLSX_SHEET_QUOTE);
      if (formula[close] !== XLSX_SHEET_SEPARATOR) {
        i = close;
        continue;
      }
      const sheetName = formula
        .slice(i + 1, close - 1)
        .split(XLSX_SHEET_QUOTE.repeat(2))
        .join(XLSX_SHEET_QUOTE);
      // '[Book.xlsx]Sheet 1'!A1 是外部工作簿引用
      const isExternal = external || sheetName.startsWith(BRACKET_OPEN);
      i = pushRef(formula, i, close + 1, sheetName, isExternal, found, keys);
      continue;
    }
    if (!isIdentChar(ch) || isIdentChar(formula[i - 1])) {
      i += 1;
      continue;
    }
    const prefix = SHEET_PREFIX_RE.exec(formula.slice(i));
    if (prefix) {
      i = pushRef(formula, i, i + prefix[0].length, prefix[1] ?? null, external, found, keys);
      continue;
    }
    const next = pushRef(formula, i, i, null, external, found, keys);
    i = next > i ? next : skipIdentifier(formula, i);
  }
  const order = new Map<string, number>();
  return found.map((token, index) => {
    const key = keys[index] ?? "";
    if (!order.has(key)) order.set(key, order.size % XLSX_REF_COLOR_COUNT);
    return { ...token, colorIndex: order.get(key) ?? 0 };
  });
}

/** 在 bodyStart 处读引用主体；读到就记下（外部引用不记），返回主体后面的位置；读不到返回 start（调用方自己前进）。 */
function pushRef(
  formula: string,
  start: number,
  bodyStart: number,
  sheetName: string | null,
  external: boolean,
  found: Omit<XlsxFormulaRefToken, "colorIndex">[],
  keys: string[],
): number {
  const body = readRefBody(formula.slice(bodyStart));
  if (!body) return bodyStart > start ? bodyStart : start;
  const end = bodyStart + body.length;
  if (external) return end;
  found.push({
    start,
    end,
    text: formula.slice(start, end),
    sheetName,
    kind: body.kind,
    range: body.range,
  });
  keys.push(`${(sheetName ?? "").toLowerCase()}!${body.key}`);
  return end;
}

/** 引用色对应的主题变量，如 var(--xlsx-ref-3)。 */
export function formulaRefColorVar(colorIndex: number): string {
  const slot =
    (((colorIndex % XLSX_REF_COLOR_COUNT) + XLSX_REF_COLOR_COUNT) % XLSX_REF_COLOR_COUNT) + 1;
  return `var(${XLSX_REF_COLOR_VAR_PREFIX}${slot})`;
}

const PLAIN_SHEET_NAME_RE = /^[A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_.\u00C0-\uFFFF]*$/;
/** 长得像 R1C1 写法的表名（R、C、R2C3）Excel 也会加引号 */
const R1C1_LIKE_RE = /^(R\d*(C\d*)?|C\d*)$/i;

/** 表名需要时加单引号（含空格、符号、数字开头、或长得像单元格地址如 Q1），内部单引号写成两个。 */
export function quoteSheetName(name: string): string {
  const looksLikeRef = readRefBodyLoose(name)?.length === name.length || R1C1_LIKE_RE.test(name);
  if (PLAIN_SHEET_NAME_RE.test(name) && !looksLikeRef) return name;
  return `${XLSX_SHEET_QUOTE}${name.split(XLSX_SHEET_QUOTE).join(XLSX_SHEET_QUOTE.repeat(2))}${XLSX_SHEET_QUOTE}`;
}

/** 把区间写成相对引用文本：A1、A1:B3、A:C、2:5；sheetName 非空时加表名前缀。 */
export function formatRangeRef(range: XlsxRangeLike, sheetName: string | null = null): string {
  const prefix = sheetName === null ? "" : `${quoteSheetName(sheetName)}${XLSX_SHEET_SEPARATOR}`;
  const wholeCols = range.r0 === 0 && range.r1 === XLSX_MAX_ROW_INDEX;
  const wholeRows = range.c0 === 0 && range.c1 === XLSX_MAX_COL_INDEX;
  let body: string;
  if (wholeCols && !wholeRows) {
    body = `${columnLabel(range.c0)}${XLSX_RANGE_SEPARATOR}${columnLabel(range.c1)}`;
  } else if (wholeRows && !wholeCols) {
    body = `${range.r0 + 1}${XLSX_RANGE_SEPARATOR}${range.r1 + 1}`;
  } else {
    const a = `${columnLabel(range.c0)}${range.r0 + 1}`;
    const b = `${columnLabel(range.c1)}${range.r1 + 1}`;
    body = a === b ? a : `${a}${XLSX_RANGE_SEPARATOR}${b}`;
  }
  return `${prefix}${body}`;
}
