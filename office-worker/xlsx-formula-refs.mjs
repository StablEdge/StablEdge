/**
 * 从公式文本里取出它引用的区间，给依赖索引用（不求值，不依赖公式引擎能不能算）。
 *
 * 认：单元格（A1、$A$1）、区间（A1:B9）、整列（A:C）、整行（1:3），都可以带工作表前缀
 * （数据!A1、'my sheet'!A1:B2）。字符串字面量里的内容跳过。
 * 名称（definedName）、结构化引用（Table1[Col]）不展开：引用它们的公式按「易变」处理，
 * 任何改动都重算，宁可多算不漏算。
 */

import { columnIndex } from "./xlsx-xml.mjs";

export const MAX_SHEET_ROW = 1048576;
export const MAX_SHEET_COL = 16383;

/** 结果取决于引用以外的东西（时间、随机数、动态引用），每次改动都要重算。 */
const VOLATILE_FN_RE = /(?<![A-Za-z0-9_.])(TODAY|NOW|RAND|RANDBETWEEN|INDIRECT|OFFSET|INFO|CELL)\s*\(/i;
/** 结构化引用 / 外部工作簿引用：没法静态解析，按易变处理。 */
const OPAQUE_REF_RE = /\[[^\]]*\]/;

const SHEET_PREFIX = String.raw`(?:('(?:[^']|'')+'|[^\s!+\-*/^&=<>(),:"'{}\[\]]+)!)?`;
const REF_BODY = String.raw`(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)`;
const REF_RE = new RegExp(String.raw`("(?:[^"]|"")*")|(?<![A-Za-z0-9_.$])${SHEET_PREFIX}${REF_BODY}(?![A-Za-z0-9_(!])`, "gi");
const IDENT_RE = /("(?:[^"]|"")*")|(?<![A-Za-z0-9_.$'!])([A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_.\u00C0-\uFFFF]*)(?![A-Za-z0-9_.(!\u00C0-\uFFFF])/g;
const CELL_PART_RE = /^\$?([A-Z]{1,3})\$?(\d+)$/i;
const COL_PART_RE = /^\$?([A-Z]{1,3})$/i;
const ROW_PART_RE = /^\$?(\d+)$/;
const BOOL_NAMES = new Set(["TRUE", "FALSE"]);
const ERROR_LITERAL_RE = /#(?:N\/A|DIV\/0!|VALUE!|NUM!|REF!|NAME\?|NULL!)/gi;

function unquoteSheet(raw) {
  if (!raw) return null;
  return raw.startsWith("'") ? raw.slice(1, -1).replaceAll("''", "'") : raw;
}

function partBounds(part) {
  const cell = part.match(CELL_PART_RE);
  if (cell) {
    const row = Number(cell[2]);
    const col = columnIndex(cell[1]);
    return { minRow: row, maxRow: row, minCol: col, maxCol: col };
  }
  const col = part.match(COL_PART_RE);
  if (col) {
    const index = columnIndex(col[1]);
    return { minRow: 1, maxRow: MAX_SHEET_ROW, minCol: index, maxCol: index };
  }
  const row = part.match(ROW_PART_RE);
  if (row) {
    const index = Number(row[1]);
    return { minRow: index, maxRow: index, minCol: 0, maxCol: MAX_SHEET_COL };
  }
  return null;
}

function bodyBounds(body) {
  const [first, second] = body.split(":");
  const a = partBounds(first);
  const b = second === undefined ? a : partBounds(second);
  if (!a || !b) return null;
  const bounds = {
    minRow: Math.min(a.minRow, b.minRow),
    maxRow: Math.max(a.maxRow, b.maxRow),
    minCol: Math.min(a.minCol, b.minCol),
    maxCol: Math.max(a.maxCol, b.maxCol),
  };
  const valid = bounds.minRow >= 1 && bounds.maxRow <= MAX_SHEET_ROW && bounds.maxCol <= MAX_SHEET_COL;
  return valid ? bounds : null;
}

/** 去掉字符串字面量和已识别的引用后，还剩下的裸标识符（不是函数名、不是布尔）就是名称引用。 */
function hasNameReference(formula) {
  const stripped = formula
    .replace(REF_RE, (match, literal) => (literal ? '""' : " "))
    .replace(ERROR_LITERAL_RE, " ");
  for (const match of stripped.matchAll(IDENT_RE)) {
    if (match[1]) continue;
    if (!BOOL_NAMES.has(match[2].toUpperCase())) return true;
  }
  return false;
}

/**
 * 公式（不带前导 `=` 也行）→ `{ refs: [{ sheet, minRow, maxRow, minCol, maxCol }], volatile }`。
 * sheet 为 null 表示公式所在的那张表。
 */
export function formulaRefs(formula) {
  const text = String(formula ?? "").replace(/^=/, "");
  const refs = [];
  for (const match of text.matchAll(REF_RE)) {
    if (match[1]) continue;
    const bounds = bodyBounds(match[3]);
    if (bounds) refs.push({ sheet: unquoteSheet(match[2]), ...bounds });
  }
  const volatile = VOLATILE_FN_RE.test(text) || OPAQUE_REF_RE.test(text) || hasNameReference(text);
  return { refs, volatile };
}
