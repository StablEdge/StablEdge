/**
 * 按路径保存时给 scope=cells 处理器的 readCell / date1904（批 2，附录 A.7；批 4 的 xlsx_fill_range 要读源格）。
 *
 * - 读的是「已经写进部件的状态」：调用方先把攒下的改值 flush 进表 XML，再调 readCell；
 *   结构类 op 改完部件后调 invalidate()。这样前面的 op（含结构类）都已生效，和会话里看到的一致。
 * - 返回 encodeCell 的形状（{ s, t, v, n?, f? }，日期格 t = "d"），没有这一格返回 null。
 *   格子解析用批 1 的 parseRowCells（共享串、共享公式子格展开同口径），编码用批 1 的 encodeCell。
 * 行列 0 基。
 */

import { parseRowCells } from "./xlsx-session-cells.mjs";
import { encodeCell } from "./xlsx-session-blocks.mjs";
import { parseStylesXml } from "./xlsx-styles-read.mjs";
import {
  SHARED_STRINGS_PATH,
  WORKBOOK_PATH,
  attr,
  decodeXml,
  parseSharedStringsXml,
  splitCellRef,
  tagRe,
} from "./xlsx-xml.mjs";

const STYLES_PATH = "xl/styles.xml";
const ROW_RE = /<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g;
const ROW_OPEN_RE = /^<row\b[^>]*>/;
const CELL_RE = tagRe("c", "g");
const CELL_OPEN_RE = /^<c\b[^>]*?\/?>/;
const FORMULA_RE = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/;
const WORKBOOK_PR_RE = /<workbookPr\b[^>]*>/;

/** workbook.xml 是否用 1904 日期系统。 */
export function isDate1904Workbook(workbookXml) {
  const tag = String(workbookXml ?? "").match(WORKBOOK_PR_RE)?.[0];
  const value = tag ? attr(tag, "date1904") : "";
  return value === "1" || value === "true";
}

/** 一张表 XML → 行号(0 基) → 行 XML。 */
function indexRows(xml) {
  const rows = new Map();
  let next = 0;
  for (const match of xml.matchAll(ROW_RE)) {
    const r = Number(attr(match[0].match(ROW_OPEN_RE)?.[0] ?? "", "r"));
    const row = Number.isInteger(r) && r > 0 ? r - 1 : next;
    next = row + 1;
    rows.set(row, match[0]);
  }
  return rows;
}

/** 共享公式母式（si → { f, r, c }），口径同 xlsx-session-cells 的 scanSharedMasters。 */
function sharedMasters(rows) {
  const masters = new Map();
  for (const [r, rowXml] of rows) {
    if (!rowXml.includes('t="shared"')) continue;
    let nextCol = 0;
    for (const match of rowXml.matchAll(CELL_RE)) {
      const open = match[0].match(CELL_OPEN_RE)?.[0] ?? "";
      const c = splitCellRef(attr(open, "r"))?.col ?? nextCol;
      nextCol = c + 1;
      const formula = match[0].match(FORMULA_RE);
      if (formula?.[2] && attr(formula[1], "t") === "shared" && attr(formula[1], "ref")) {
        masters.set(attr(formula[1], "si"), { f: decodeXml(formula[2]), r, c });
      }
    }
  }
  return masters;
}

/** parts 见 xlsx-parts.mjs（read / sheetPart）。 */
export function createPartsCellReader(parts) {
  let strings = null;
  let styles = null;
  const sheets = new Map();
  const sheetOf = (sheetId) => {
    const part = parts.sheetPart(sheetId);
    if (!part) return null;
    let sheet = sheets.get(part);
    if (!sheet) {
      const rows = indexRows(parts.read(part) ?? "");
      let masters = null;
      sheet = { rows, parsed: new Map(), masters: () => (masters ??= sharedMasters(rows)) };
      sheets.set(part, sheet);
    }
    return sheet;
  };
  const ctxOf = (sheet) => ({
    strings: () => (strings ??= parseSharedStringsXml(parts.read(SHARED_STRINGS_PATH) ?? "")),
    masters: sheet.masters,
  });
  return {
    /** 部件变了（flush 或结构类 op 之后）：丢掉解析缓存。 */
    invalidate() {
      strings = null;
      styles = null;
      sheets.clear();
    },
    get date1904() {
      return isDate1904Workbook(parts.read(WORKBOOK_PATH));
    },
    readCell(sheetId, r0, c0) {
      const sheet = sheetOf(String(sheetId));
      const rowXml = sheet?.rows.get(r0);
      if (!rowXml) return null;
      let cells = sheet.parsed.get(r0);
      if (!cells) {
        cells = new Map(parseRowCells(rowXml, r0, ctxOf(sheet)).map((cell) => [cell.c, cell.base]));
        sheet.parsed.set(r0, cells);
      }
      const base = cells.get(c0);
      if (!base) return null;
      styles ??= parseStylesXml(parts.read(STYLES_PATH) ?? "").xfs;
      return encodeCell({ styles }, String(sheetId), base);
    },
  };
}
