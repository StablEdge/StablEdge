/**
 * 工作表 `<sheetData>` 的行 / 格模型：一次切开、改完一次拼回，供插删行列、排序、改样式、
 * 替换这类「一个 op 要碰很多格」的写入用（逐格正则替换是 N 次全表复制，大表会超时）。
 *
 * 行列位置 1 基（列 A = 1），与 xlsx-ref-shift.mjs 同一口径。没碰过的行和格原样拼回。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { attr, columnIndex, columnLabel, tagRe } from "./xlsx-xml.mjs";

const SHEET_DATA_RE = /<sheetData\s*\/>|<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/;
const CELL_REF_RE = /^([A-Z]{1,3})(\d+)$/;
const ROW_OPEN_RE = /^<row\b[^>]*?\/?>/;
const R_ATTR_RE = /\br="[^"]*"/;

function cellRefOf(cellXml) {
  return attr(cellXml.match(/^<c\b[^>]*>/)?.[0] ?? cellXml, "r").toUpperCase();
}

function parseCells(body, rowNumber) {
  const cells = [];
  let nextCol = 1;
  for (const match of body.matchAll(tagRe("c", "g"))) {
    const xml = match[0];
    const ref = cellRefOf(xml);
    const parsed = ref.match(CELL_REF_RE);
    // r 缺省的格按 OOXML 规则顺延上一格；写回时统一补上 r。
    const col = parsed ? columnIndex(parsed[1]) + 1 : nextCol;
    cells.push({ col, xml: parsed ? xml : setCellRef(xml, `${columnLabel(col - 1)}${rowNumber}`) });
    nextCol = col + 1;
  }
  return cells;
}

/** 切开工作表 XML：{ head, rows: [{ r, open, cells: [{ col, xml }] }], tail }。 */
export function parseSheetRows(xml) {
  const match = String(xml).match(SHEET_DATA_RE);
  if (!match) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "worksheet has no sheetData");
  const head = xml.slice(0, match.index);
  const tail = xml.slice((match.index ?? 0) + match[0].length);
  const rows = [];
  let nextRow = 1;
  for (const rowMatch of (match[1] ?? "").matchAll(tagRe("row", "g"))) {
    const rowXml = rowMatch[0];
    const open = rowXml.match(ROW_OPEN_RE)?.[0] ?? "<row>";
    const r = Number(attr(open, "r")) || nextRow;
    const body = open.endsWith("/>") ? "" : rowXml.slice(open.length, -"</row>".length);
    rows.push({ r, open: open.endsWith("/>") ? `${open.slice(0, -2)}>` : open, cells: parseCells(body, r) });
    nextRow = r + 1;
  }
  return { head, rows, tail };
}

/** 改 `<c>` 的 r 属性（没有就补上）。 */
export function setCellRef(cellXml, ref) {
  const open = cellXml.match(/^<c\b[^>]*?(\/?)>/)?.[0] ?? "<c>";
  const nextOpen = R_ATTR_RE.test(open) ? open.replace(R_ATTR_RE, `r="${ref}"`) : open.replace(/^<c\b/, `<c r="${ref}"`);
  return `${nextOpen}${cellXml.slice(open.length)}`;
}

/** 改开始标签里的一个属性；value 为 null 时删掉它。value 要已按属性转义。 */
export function setOpenAttr(open, name, value) {
  const re = new RegExp(`\\s${name}="[^"]*"`);
  const without = open.replace(re, "");
  if (value === null || value === undefined) return without;
  // 用函数替换：值里可能有 $1、$& 这类替换模式（如公式 $A$1、提示文字里的金额）。
  return without.replace(/\s*(\/?)>$/, (_, slash) => ` ${name}="${value}"${slash}>`);
}

/** 原位只换一个已有属性的值，不改属性顺序（存回的 XML 只差这个值）；没有这个属性时同 setOpenAttr 追加。 */
export function replaceOpenAttrValue(open, name, value) {
  const re = new RegExp(`(\\s${name}=")[^"]*(")`);
  if (!re.test(open)) return setOpenAttr(open, name, value);
  return open.replace(re, (_, head, tail) => `${head}${value}${tail}`);
}

/** 字面替换第一处 `search`：String.replace 的字符串替换会解释 $ 模式，这里一律不解释。 */
export function replaceLiteral(source, search, replacement) {
  return String(source).replace(search, () => replacement);
}

/** 拼回工作表 XML：行按行号、格按列号排序，空行（没有格也没有行属性）去掉，`spans` 提示一律去掉。 */
export function renderSheetRows(model) {
  const rows = [...model.rows].sort((a, b) => a.r - b.r);
  const body = rows
    .map((row) => {
      const open = setOpenAttr(setOpenAttr(row.open, "spans", null), "r", String(row.r));
      const cells = [...row.cells].sort((a, b) => a.col - b.col).map((cell) => setCellRef(cell.xml, `${columnLabel(cell.col - 1)}${row.r}`));
      if (cells.length === 0 && open === `<row r="${row.r}">`) return "";
      return cells.length === 0 ? `${open.slice(0, -1)}/>` : `${open}${cells.join("")}</row>`;
    })
    .join("");
  return `${model.head}${body ? `<sheetData>${body}</sheetData>` : "<sheetData/>"}${model.tail}`;
}

/** `<c>` 的开始标签（自闭合时含 `/>`）。只看开始标签，避免把 `<f t="shared">` 的 t 当成格类型。 */
export function cellOpenTag(cellXml) {
  return cellXml.match(/^<c\b[^>]*?\/?>/)?.[0] ?? "<c>";
}

export function cellStyleIndex(cellXml) {
  return Number(attr(cellOpenTag(cellXml), "s")) || 0;
}

/** 换样式索引；0 时去掉 s 属性。 */
export function withCellStyle(cellXml, styleIndex) {
  const open = cellOpenTag(cellXml);
  return `${setOpenAttr(open, "s", styleIndex ? String(styleIndex) : null)}${cellXml.slice(open.length)}`;
}

/** 行里第 col 列的格；没有时 create 为真就补一个空格（只带 r）。 */
export function rowCell(row, col, create) {
  const found = row.cells.find((cell) => cell.col === col);
  if (found || !create) return found ?? null;
  const cell = { col, xml: `<c r="${columnLabel(col - 1)}${row.r}"/>` };
  row.cells.push(cell);
  return cell;
}

/** 按行号取行，没有时建一个空行（不加进模型，调用方自己 push）。 */
export function rowIndexMap(model) {
  return new Map(model.rows.map((row) => [row.r, row]));
}

export function ensureRow(model, index, r) {
  const existing = index.get(r);
  if (existing) return existing;
  const row = { r, open: `<row r="${r}">`, cells: [] };
  model.rows.push(row);
  index.set(r, row);
  return row;
}

/** 区域地址 → 1 基的 { top, left, bottom, right }；整行 / 整列写法不收。不合法抛 OFFICE_CELL_REF_INVALID。 */
export function parseBox(range, maxRow, maxCol) {
  const [a, b = a] = String(range ?? "").trim().toUpperCase().replaceAll("$", "").split(":");
  const start = a.match(CELL_REF_RE);
  const end = b.match(CELL_REF_RE);
  const box = start && end
    ? {
        top: Math.min(Number(start[2]), Number(end[2])),
        bottom: Math.max(Number(start[2]), Number(end[2])),
        left: Math.min(columnIndex(start[1]), columnIndex(end[1])) + 1,
        right: Math.max(columnIndex(start[1]), columnIndex(end[1])) + 1,
      }
    : null;
  if (!box || box.top < 1 || box.bottom > maxRow || box.right > maxCol) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.CELL_REF_INVALID, `invalid range: ${range}`);
  }
  return box;
}

/** 列字母 → 1 基列号；不合法抛 OFFICE_CELL_REF_INVALID。 */
export function parseColumn(label, maxCol) {
  const text = String(label ?? "").trim().toUpperCase().replaceAll("$", "");
  const col = /^[A-Z]{1,3}$/.test(text) ? columnIndex(text) + 1 : 0;
  if (col < 1 || col > maxCol) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.CELL_REF_INVALID, `invalid column: ${label}`);
  return col;
}
