/**
 * 按行改写一张表的 XML（设计第 11.2 节）：只重写被改到的行，其余字节原样拼回。
 *
 * - edits：Map<行号(1 基), Map<列(0 基), CellInput>>，CellInput 见 xlsx-range-input。
 * - cached：Map<行号, Map<列, 结果文本>>，公式格的新缓存值（编辑过的公式和被波及的脏公式）。
 *
 * 规则：
 * - 改写的格子保留原样式号 s（输入带 style 时用它，填充带源格样式）；空输入且有样式时留一个带样式的空格。
 * - 被覆盖的格子如果是共享公式主格，同组从属格先按相对偏移展开成显式公式（和 xlsx-write-cell 同口径）。
 *   主格总在共享区的左上角，所以顺着行往下扫一遍就能展开完。
 * - 新格子按列有序插进行里，新行按行号有序插进 sheetData。被改写的行去掉 spans（只是提示，可省）。
 * - 没写 r 的行 / 格子按前一个加一推算；被改写的行里给每个格子补上 r，免得插格后位置错。
 * - dimension 只放大不缩小。
 */

import { shiftFormulaRefs } from "./xlsx-formula.mjs";
import { CELL_TYPE, INPUT_KIND, buildInputCellXml, typeOfResult } from "./xlsx-range-input.mjs";
import { sameResult } from "./xlsx-write-recalc.mjs";
import { attr, columnLabel, decodeXml, escapeXml, splitCellRef, tagRe } from "./xlsx-xml.mjs";

const ROW_RE = /<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g;
const OPEN_TAG_RE = /^<[a-zA-Z]+\b[^>]*>/;
const FORMULA_TAG_RE = /<f\b[^>]*\/>|<f\b[^>]*>[\s\S]*?<\/f>/;
const VALUE_TAG_RE = /<v(?:\s[^>]*)?>[\s\S]*?<\/v>|<v\s*\/>/;
const ROW_CLOSE = "</row>";
const RESULT_TYPE_ATTR = new Map([
  [CELL_TYPE.NUMBER, ""],
  [CELL_TYPE.STRING, "str"],
  [CELL_TYPE.BOOL, "b"],
  [CELL_TYPE.ERROR, "e"],
]);

function openTagOf(xml) {
  return xml.match(OPEN_TAG_RE)?.[0] ?? "";
}

function formulaTagOf(cellXml) {
  return cellXml.match(FORMULA_TAG_RE)?.[0] ?? null;
}

function cachedTextOf(cellXml) {
  const tag = cellXml.match(VALUE_TAG_RE)?.[0];
  if (!tag || tag.endsWith("/>")) return "";
  return decodeXml(tag.replace(/^<v(?:\s[^>]*)?>|<\/v>$/g, ""));
}

/** 公式格换上新的缓存值 `<v>` 和 `t`；公式标签（含自闭合的共享从属）原样保留。 */
export function withCachedValue(cellXml, result) {
  const fTag = formulaTagOf(cellXml);
  if (!fTag || cellXml.endsWith("/>")) return cellXml;
  const open = openTagOf(cellXml);
  const type = typeOfResult(result);
  const tAttr = RESULT_TYPE_ATTR.get(type) ?? "str";
  const bare = open.replace(/\st="[^"]*"/, "");
  const nextOpen = tAttr ? bare.replace(/>$/, ` t="${tAttr}">`) : bare;
  const text = type === CELL_TYPE.BOOL ? (result === "TRUE" ? "1" : "0") : result;
  const body = cellXml.slice(open.length).replace(VALUE_TAG_RE, "");
  const at = body.indexOf(fTag) + fTag.length;
  return `${nextOpen}${body.slice(0, at)}<v>${escapeXml(text)}</v>${body.slice(at)}`;
}

function withRef(cellXml, ref) {
  const open = openTagOf(cellXml);
  if (/\sr="/.test(open)) return cellXml;
  return cellXml.replace(/^<c\b/, `<c r="${ref}"`);
}

function parseRef(text) {
  const [first, second] = String(text).toUpperCase().replaceAll("$", "").split(":");
  const a = splitCellRef(first);
  const b = second ? splitCellRef(second) : a;
  if (!a || !b) return null;
  return {
    minRow: Math.min(a.row, b.row),
    maxRow: Math.max(a.row, b.row),
    minCol: Math.min(a.col, b.col),
    maxCol: Math.max(a.col, b.col),
  };
}

/** 被覆盖的格子若是共享公式主格，记下这一组，后面的行按组展开从属格。 */
function noteSharedMaster(cellXml, row, col, groups) {
  const fTag = formulaTagOf(cellXml);
  if (!fTag || fTag.endsWith("/>") || attr(fTag, "t") !== "shared") return;
  const range = parseRef(attr(fTag, "ref"));
  if (!range) return;
  const text = decodeXml(fTag.replace(/^<f\b[^>]*>|<\/f>$/g, ""));
  groups.push({ si: attr(fTag, "si"), text, row, col, range });
}

/** 共享从属格（`<f t="shared" si="N"/>`）→ 显式公式；不属于已覆盖的组就原样返回。 */
function materializeDependent(cellXml, row, col, groups) {
  const fTag = formulaTagOf(cellXml);
  if (!fTag || attr(fTag, "t") !== "shared" || !/\/>$|>\s*<\/f>$/.test(fTag)) return cellXml;
  const si = attr(fTag, "si");
  const group = groups.find(
    (g) =>
      g.si === si &&
      row >= g.range.minRow &&
      row <= g.range.maxRow &&
      col >= g.range.minCol &&
      col <= g.range.maxCol,
  );
  if (!group) return cellXml;
  const shifted = shiftFormulaRefs(group.text, row - group.row, col - group.col);
  return cellXml.replace(fTag, `<f>${escapeXml(shifted)}</f>`);
}

class RowWriter {
  constructor(edits, cached) {
    this.edits = edits;
    this.cached = cached;
    this.groups = [];
    this.formulaTouched = false;
    this.maxRow = 0;
    this.maxCol = -1;
  }

  /** 编辑过的格子 → 新 XML（空串表示删掉这格）。 */
  editedCell(row, col, input, previousXml) {
    const ref = `${columnLabel(col)}${row}`;
    if (previousXml) noteSharedMaster(previousXml, row, col, this.groups);
    if (input.kind === INPUT_KIND.FORMULA || (previousXml && formulaTagOf(previousXml))) this.formulaTouched = true;
    const style = input.style ?? (previousXml ? attr(openTagOf(previousXml), "s") : "");
    let xml = buildInputCellXml(ref, input, style || null);
    const result = this.cached?.get(row)?.get(col);
    if (xml && input.kind === INPUT_KIND.FORMULA && result) xml = withCachedValue(xml, result);
    if (xml && input.kind !== INPUT_KIND.EMPTY) {
      this.maxRow = Math.max(this.maxRow, row);
      this.maxCol = Math.max(this.maxCol, col);
    }
    return xml;
  }

  /** 没编辑的格子：展开共享从属、换缓存值。 */
  keptCell(row, col, cellXml) {
    let xml = this.groups.length > 0 ? materializeDependent(cellXml, row, col, this.groups) : cellXml;
    const result = this.cached?.get(row)?.get(col);
    if (result && formulaTagOf(xml) && !sameResult(cachedTextOf(xml), result)) {
      xml = withCachedValue(xml, result);
      this.formulaTouched = true;
    }
    return xml;
  }

  /** 行号之前的共享组都已过期，丢掉。 */
  pruneGroups(row) {
    if (this.groups.length > 0) this.groups = this.groups.filter((g) => g.range.maxRow >= row);
  }

  needsRow(row) {
    return this.edits.has(row) || (this.cached?.has(row) ?? false) || this.groups.length > 0;
  }

  rewriteRow(rowXml, row) {
    const selfClosing = !rowXml.endsWith(ROW_CLOSE);
    const open = selfClosing ? `${rowXml.slice(0, -2)}>` : openTagOf(rowXml);
    const body = selfClosing ? "" : rowXml.slice(open.length, -ROW_CLOSE.length);
    const rowEdits = this.edits.get(row) ?? new Map();
    const pending = [...rowEdits.keys()].sort((a, b) => a - b);
    const seen = new Set();
    const pieces = [];
    let changed = false;
    let last = 0;
    let prevCol = -1;
    let next = 0;
    const flushNewCells = (beforeCol) => {
      while (next < pending.length && pending[next] < beforeCol) {
        const col = pending[next];
        next += 1;
        if (seen.has(col)) continue;
        const xml = this.editedCell(row, col, rowEdits.get(col), "");
        if (xml) {
          pieces.push(xml);
          changed = true;
        }
      }
    };
    for (const match of body.matchAll(tagRe("c", "g"))) {
      const cellXml = match[0];
      const ref = attr(openTagOf(cellXml), "r");
      const col = ref ? (splitCellRef(ref.toUpperCase())?.col ?? prevCol + 1) : prevCol + 1;
      prevCol = col;
      pieces.push(body.slice(last, match.index));
      last = match.index + cellXml.length;
      flushNewCells(col);
      const filled = withRef(cellXml, `${columnLabel(col)}${row}`);
      let xml;
      if (rowEdits.has(col)) {
        seen.add(col);
        xml = this.editedCell(row, col, rowEdits.get(col), filled);
      } else {
        xml = this.keptCell(row, col, filled);
      }
      if (xml !== cellXml) changed = true;
      pieces.push(xml);
    }
    flushNewCells(Number.POSITIVE_INFINITY);
    if (!changed) return rowXml;
    pieces.push(body.slice(last));
    const nextOpen = open.replace(/\sspans="[^"]*"/, "");
    const withR = /\sr="/.test(nextOpen) ? nextOpen : nextOpen.replace(/^<row\b/, `<row r="${row}"`);
    return `${withR}${pieces.join("")}${ROW_CLOSE}`;
  }

  newRow(row) {
    const rowEdits = this.edits.get(row);
    if (!rowEdits) return "";
    const cells = [...rowEdits.keys()]
      .sort((a, b) => a - b)
      .map((col) => this.editedCell(row, col, rowEdits.get(col), ""))
      .join("");
    return cells ? `<row r="${row}">${cells}${ROW_CLOSE}` : "";
  }
}

function sheetDataBounds(xml) {
  const selfClosing = xml.match(/<sheetData\b[^>]*\/>/);
  if (selfClosing) {
    const open = selfClosing[0].replace(/\s*\/>$/, ">");
    const normalized = `${xml.slice(0, selfClosing.index)}${open}</sheetData>${xml.slice(selfClosing.index + selfClosing[0].length)}`;
    return { xml: normalized, start: selfClosing.index + open.length, end: selfClosing.index + open.length };
  }
  const open = xml.match(/<sheetData\b[^>]*>/);
  const end = xml.indexOf("</sheetData>");
  if (!open || end < 0) throw new Error("worksheet has no sheetData");
  return { xml, start: open.index + open[0].length, end };
}

function growDimension(xml, writer) {
  if (writer.maxCol < 0) return xml;
  return xml.replace(/<dimension\b[^>]*\/>/, (tag) => {
    const range = parseRef(attr(tag, "ref"));
    if (!range) return tag;
    const maxRow = Math.max(range.maxRow, writer.maxRow);
    const maxCol = Math.max(range.maxCol, writer.maxCol);
    if (maxRow === range.maxRow && maxCol === range.maxCol) return tag;
    const ref = `${columnLabel(range.minCol)}${range.minRow}:${columnLabel(maxCol)}${maxRow}`;
    return tag.replace(/\bref="[^"]*"/, `ref="${ref}"`);
  });
}

/**
 * 改写一张表。返回 `{ xml, changed, formulaTouched }`；没有任何变化时 xml 就是原串。
 */
export function rewriteSheetRows(sourceXml, { edits = new Map(), cached = null } = {}) {
  if (edits.size === 0 && (!cached || cached.size === 0)) return { xml: sourceXml, changed: false, formulaTouched: false };
  const { xml, start, end } = sheetDataBounds(sourceXml);
  const writer = new RowWriter(edits, cached);
  const newRows = [...edits.keys()].sort((a, b) => a - b);
  const out = [];
  // 从文件头开始拼：sheetData 之前的 worksheet / dimension 等原样保留。
  let last = 0;
  let nextNew = 0;
  let prevRow = 0;
  const insertNewRows = (beforeRow, at) => {
    let inserted = "";
    while (nextNew < newRows.length && newRows[nextNew] < beforeRow) {
      inserted += writer.newRow(newRows[nextNew]);
      nextNew += 1;
    }
    if (!inserted) return;
    out.push(xml.slice(last, at), inserted);
    last = at;
  };
  ROW_RE.lastIndex = start;
  for (let match = ROW_RE.exec(xml); match && match.index < end; match = ROW_RE.exec(xml)) {
    const rowXml = match[0];
    const row = Number(attr(openTagOf(rowXml), "r")) || prevRow + 1;
    prevRow = row;
    insertNewRows(row, match.index);
    if (newRows[nextNew] === row) nextNew += 1;
    writer.pruneGroups(row);
    if (!writer.needsRow(row)) continue;
    const next = writer.rewriteRow(rowXml, row);
    if (next === rowXml) continue;
    out.push(xml.slice(last, match.index), next);
    last = match.index + rowXml.length;
  }
  ROW_RE.lastIndex = 0;
  insertNewRows(Number.POSITIVE_INFINITY, end);
  if (out.length === 0) return { xml: sourceXml, changed: false, formulaTouched: writer.formulaTouched };
  out.push(xml.slice(last));
  return { xml: growDimension(out.join(""), writer), changed: true, formulaTouched: writer.formulaTouched };
}
