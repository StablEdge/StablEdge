/**
 * 单元格写入：值 / 公式落到 `<c>`，保留原样式（s），新行按行号有序插入，
 * 覆盖共享公式主格前先把同组从属格展开为显式公式，避免它们丢公式。
 * 缓存值 `<v>` 由 xlsx-write-recalc.mjs 在整批 op 之后统一重算。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { shiftFormulaRefs } from "./xlsx-formula.mjs";
import { attr, decodeXml, escapeXml, replaceAt, splitCellRef, tagRe } from "./xlsx-xml.mjs";

const FORMULA_PREFIX = "=";
const NUMBER_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** Excel 上限：XFD 列（16384）、1048576 行。 */
const MAX_COLUMN_INDEX = 16383;
const MAX_ROW_NUMBER = 1048576;
const EMPTY_SHEET_DATA_RE = /<sheetData\s*\/>/;

/** 规范化并校验单元格地址；不合法抛 OFFICE_CELL_REF_INVALID。 */
export function normalizeCellRef(cell) {
  const ref = String(cell ?? "").trim().toUpperCase().replaceAll("$", "");
  const address = splitCellRef(ref);
  if (!address || address.col > MAX_COLUMN_INDEX || address.row > MAX_ROW_NUMBER) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.CELL_REF_INVALID, `invalid cell reference: ${cell}`);
  }
  return { ref, ...address };
}

function cellMatcher(ref) {
  return new RegExp(`<c\\b(?=[^>]*\\br="${ref}")[^>]*/>|<c\\b(?=[^>]*\\br="${ref}")[^>]*>[\\s\\S]*?</c>`);
}

function rowMatcher(rowNumber) {
  return new RegExp(`<row\\b(?=[^>]*\\br="${rowNumber}")[^>]*/>|<row\\b(?=[^>]*\\br="${rowNumber}")[^>]*>[\\s\\S]*?</row>`);
}

/**
 * 生成新的 `<c>`：`=` 开头写公式（缓存值留给重算），数字写数值，其余写内联字符串；
 * 空值且原格有样式时保留带样式的空格，避免清值顺带清掉格式。
 */
export function buildCellXml(ref, value, previousXml = "") {
  const style = previousXml.match(/\bs="[^"]*"/)?.[0];
  const styleAttr = style ? ` ${style}` : "";
  const text = String(value ?? "");
  if (text === "") return style ? `<c r="${ref}"${styleAttr}/>` : "";
  if (text.startsWith(FORMULA_PREFIX)) {
    return `<c r="${ref}"${styleAttr}><f>${escapeXml(text.slice(FORMULA_PREFIX.length))}</f></c>`;
  }
  if (NUMBER_RE.test(text.trim())) return `<c r="${ref}"${styleAttr}><v>${text.trim()}</v></c>`;
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

function insertCell(rowXml, cellXml, target) {
  if (!cellXml) return rowXml;
  for (const match of rowXml.matchAll(tagRe("c", "g"))) {
    const current = splitCellRef(attr(match[0], "r"));
    if (current && current.col > target.col) return replaceAt(rowXml, match.index ?? 0, "", cellXml);
  }
  return rowXml.replace("</row>", `${cellXml}</row>`);
}

/** 新行按行号有序插入（OOXML 要求 row 升序，乱序会让 Excel 报修复）。 */
function insertRow(xml, rowNumber, cellXml) {
  if (!cellXml) return xml;
  const newRow = `<row r="${rowNumber}">${cellXml}</row>`;
  const normalized = xml.replace(EMPTY_SHEET_DATA_RE, "<sheetData></sheetData>");
  for (const match of normalized.matchAll(tagRe("row", "g"))) {
    if (Number(attr(match[0], "r")) > rowNumber) return replaceAt(normalized, match.index ?? 0, "", newRow);
  }
  return normalized.replace("</sheetData>", `${newRow}</sheetData>`);
}

/**
 * 被覆盖的格若是共享公式主格（`<f t="shared" ref=… si=N>文本</f>`），同组从属格只有
 * `<f t="shared" si="N"/>`、没有公式文本；主格一改它们就丢公式。先按相对偏移展开成显式公式。
 */
function materializeSharedGroup(xml, masterXml, master) {
  const fXml = masterXml.match(/<f\b[^>]*>[\s\S]*?<\/f>/)?.[0] ?? "";
  if (attr(fXml, "t") !== "shared" || !attr(fXml, "ref")) return xml;
  const si = attr(fXml, "si");
  const text = decodeXml(fXml.replace(/^<f\b[^>]*>|<\/f>$/g, ""));
  return xml.replace(tagRe("c", "g"), (cellXml) => {
    const dependentF = cellXml.match(/<f\b[^>]*\/>|<f\b[^>]*>\s*<\/f>/)?.[0];
    if (!dependentF || attr(dependentF, "t") !== "shared" || attr(dependentF, "si") !== si) return cellXml;
    const at = splitCellRef(attr(cellXml, "r"));
    if (!at) return cellXml;
    const shifted = shiftFormulaRefs(text, at.row - master.row, at.col - master.col);
    return cellXml.replace(dependentF, `<f>${escapeXml(shifted)}</f>`);
  });
}

/** 写一个单元格，返回新的工作表 XML。地址不合法抛 OFFICE_CELL_REF_INVALID。 */
export function writeCell(xml, cell, value) {
  return writeCellWith(xml, cell, (ref, previousXml) => buildCellXml(ref, value, previousXml));
}

/** 同 writeCell，新 `<c>` 由 build(ref, 原格 XML) 生成（xlsx_set_range_values 用）。 */
export function writeCellWith(xml, cell, build) {
  const target = normalizeCellRef(cell);
  let sheetXml = xml;
  let existing = sheetXml.match(cellMatcher(target.ref));
  if (existing) {
    const materialized = materializeSharedGroup(sheetXml, existing[0], target);
    if (materialized !== sheetXml) {
      sheetXml = materialized;
      existing = sheetXml.match(cellMatcher(target.ref));
    }
  }
  const nextCell = build(target.ref, existing?.[0] ?? "");
  if (existing) return replaceAt(sheetXml, existing.index ?? 0, existing[0], nextCell);
  const row = sheetXml.match(rowMatcher(target.row));
  if (!row) return insertRow(sheetXml, target.row, nextCell);
  const openRow = row[0].endsWith("/>") ? `${row[0].slice(0, -2)}></row>` : row[0];
  return replaceAt(sheetXml, row.index ?? 0, row[0], insertCell(openRow, nextCell, target));
}

/** 公式 op 的值：统一成 `=` 开头；空公式视为不合法 payload。 */
export function formulaValue(formula) {
  const text = String(formula ?? "").trim();
  const body = text.startsWith(FORMULA_PREFIX) ? text.slice(FORMULA_PREFIX.length).trim() : text;
  if (!body) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "formula must not be empty");
  return `${FORMULA_PREFIX}${body}`;
}
