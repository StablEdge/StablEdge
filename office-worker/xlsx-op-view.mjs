/**
 * 视图与尺寸：xlsx_set_freeze（冻结窗格）、xlsx_set_col_width（列宽 / 隐藏列）、
 * xlsx_set_row_height（行高 / 隐藏行）。只改被指定那张表的 XML。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { layoutChangedOf, readSheetXml, resolveSheet } from "./xlsx-op-parts.mjs";
import { MAX_COL, MAX_ROW } from "./xlsx-ref-shift.mjs";
import { ensureRow, parseColumn, parseSheetRows, renderSheetRows, rowIndexMap, setOpenAttr } from "./xlsx-sheet-rows.mjs";
import { attr, columnLabel } from "./xlsx-xml.mjs";

/** Excel 默认列宽（字符数），隐藏列又没有宽度时写它。 */
const DEFAULT_COL_WIDTH = 8.43;
const MAX_COL_WIDTH = 255;
const MAX_ROW_HEIGHT_PT = 409;
/** 一次最多改这么多行：每行都要落一个 `<row>`，再多会让文件暴涨。 */
export const MAX_ROW_SPAN = 100000;
/** sheetViews 之后、cols 之前的元素（CT_Worksheet 顺序）；没有 sheetViews 时插在第一个之前。 */
const AFTER_SHEET_VIEWS = Object.freeze(["sheetFormatPr", "cols", "sheetData"]);

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

function loadSheetXml(parts, ctx, sheetRef) {
  const sheet = resolveSheet(parts, ctx, sheetRef);
  return { sheet, xml: readSheetXml(parts, sheet) };
}

function count(op, field, max) {
  const value = Number(op?.[field] ?? 0);
  if (!Number.isInteger(value) || value < 0 || value >= max) throw invalid(`${field} must be an integer in 0..${max - 1}`);
  return value;
}

function ensureSheetView(xml) {
  if (/<sheetView\b/.test(xml)) return xml;
  const block = '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  for (const tag of AFTER_SHEET_VIEWS) {
    const at = xml.search(new RegExp(`<${tag}\\b`));
    if (at >= 0) return `${xml.slice(0, at)}${block}${xml.slice(at)}`;
  }
  throw invalid("worksheet has no sheetData");
}

/** 冻结前 rows 行、cols 列的 pane + selection（OOXML §18.3.1.66）。 */
export function freezePaneXml(rows, cols) {
  const topLeft = `${columnLabel(cols)}${rows + 1}`;
  const pane = rows && cols ? "bottomRight" : rows ? "bottomLeft" : "topRight";
  const split = `${cols ? ` xSplit="${cols}"` : ""}${rows ? ` ySplit="${rows}"` : ""}`;
  return `<pane${split} topLeftCell="${topLeft}" activePane="${pane}" state="frozen"/><selection pane="${pane}" activeCell="${topLeft}" sqref="${topLeft}"/>`;
}

/** 执行 xlsx_set_freeze（注册表处理器，scope = "parts"）；rows = cols = 0 取消冻结。只改第一个 sheetView。 */
export function setFreeze(parts, op, ctx) {
  const { sheet, xml } = loadSheetXml(parts, ctx, op?.sheet_id);
  const rows = count(op, "rows", MAX_ROW);
  const cols = count(op, "cols", MAX_COL);
  const next = ensureSheetView(xml).replace(/<sheetView\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetView>)/, (whole, body = "") => {
    const open = whole.match(/^<sheetView\b[^>]*?(?=\/?>)/)[0];
    // 去掉旧 pane 和挂在分栏上的 selection；不带 pane 的 selection（左上区）保留。
    const kept = body.replace(/<pane\b[^>]*\/>/g, "").replace(/<selection\b(?=[^>]*\bpane=")[^>]*\/>/g, "");
    const inner = rows || cols ? `${freezePaneXml(rows, cols)}${kept.replace(/<selection\b[^>]*\/>/g, "")}` : kept;
    return inner ? `${open}>${inner}</sheetView>` : `${open}/>`;
  });
  if (next !== xml) parts.write(sheet.path, next);
  return layoutChangedOf(sheet);
}

function optionalNumber(op, field, max) {
  const raw = op?.[field];
  if (raw === undefined || raw === null) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > max) throw invalid(`${field} must be a number in 0..${max}`);
  return value;
}

function optionalBool(op, field) {
  const raw = op?.[field];
  return raw === undefined || raw === null ? undefined : raw === true;
}

/** `<col>` 的属性表（不含 min / max）。 */
function colAttrs(tag) {
  return [...tag.matchAll(/\s([\w:]+)="([^"]*)"/g)].filter((m) => m[1] !== "min" && m[1] !== "max").map((m) => [m[1], m[2]]);
}

function renderCols(perCol) {
  const out = [];
  let run = null;
  for (const [col, attrs] of [...perCol.entries()].sort((a, b) => a[0] - b[0])) {
    const key = attrs.map(([k, v]) => `${k}="${v}"`).join(" ");
    if (run && run.key === key && run.max === col - 1) run.max = col;
    else out.push((run = { min: col, max: col, key }));
  }
  return out.map((r) => `<col min="${r.min}" max="${r.max}"${r.key ? ` ${r.key}` : ""}/>`).join("");
}

function setAttr(attrs, name, value) {
  const rest = attrs.filter(([k]) => k !== name);
  return value === null ? rest : [...rest, [name, value]];
}

/** 执行 xlsx_set_col_width：宽度单位是 Excel 字符宽；width 和 hidden 至少给一个。 */
export function setColWidth(parts, op, ctx) {
  const { sheet, xml } = loadSheetXml(parts, ctx, op?.sheet_id);
  const first = parseColumn(op?.start_col, MAX_COL);
  const last = parseColumn(op?.end_col ?? op?.start_col, MAX_COL);
  const width = optionalNumber(op, "width", MAX_COL_WIDTH);
  const hidden = optionalBool(op, "hidden");
  if (width === undefined && hidden === undefined) throw invalid("xlsx_set_col_width needs width or hidden");
  const defaultWidth = attr(xml.match(/<sheetFormatPr\b[^>]*>/)?.[0] ?? "", "defaultColWidth") || String(DEFAULT_COL_WIDTH);
  const perCol = new Map();
  for (const m of xml.matchAll(/<col\b[^>]*\/>/g)) {
    for (let c = Number(attr(m[0], "min")); c <= Number(attr(m[0], "max")); c += 1) perCol.set(c, colAttrs(m[0]));
  }
  for (let c = Math.min(first, last); c <= Math.max(first, last); c += 1) {
    let attrs = perCol.get(c) ?? [];
    if (width !== undefined) attrs = setAttr(setAttr(attrs, "width", String(width)), "customWidth", "1");
    else if (!attrs.some(([k]) => k === "width")) attrs = setAttr(attrs, "width", defaultWidth);
    if (hidden !== undefined) attrs = setAttr(attrs, "hidden", hidden ? "1" : null);
    perCol.set(c, attrs);
  }
  const cols = `<cols>${renderCols(perCol)}</cols>`;
  const next = /<cols\b/.test(xml)
    ? xml.replace(/<cols\b[^>]*?(?:\/>|>[\s\S]*?<\/cols>)/, () => cols)
    : xml.replace(/<sheetData\b/, (tag) => `${cols}${tag}`);
  parts.write(sheet.path, next);
  return layoutChangedOf(sheet);
}

function rowNumber(op, field) {
  const value = Number(op?.[field]);
  if (!Number.isInteger(value) || value < 1 || value > MAX_ROW) throw invalid(`${field} must be an integer in 1..${MAX_ROW}`);
  return value;
}

/** 执行 xlsx_set_row_height：行高单位是磅；height_pt 和 hidden 至少给一个。 */
export function setRowHeight(parts, op, ctx) {
  const { sheet, xml } = loadSheetXml(parts, ctx, op?.sheet_id);
  const a = rowNumber(op, "start_row");
  const b = op?.end_row === undefined || op?.end_row === null ? a : rowNumber(op, "end_row");
  const [first, last] = [Math.min(a, b), Math.max(a, b)];
  if (last - first + 1 > MAX_ROW_SPAN) throw invalid(`at most ${MAX_ROW_SPAN} rows per op`);
  const height = optionalNumber(op, "height_pt", MAX_ROW_HEIGHT_PT);
  const hidden = optionalBool(op, "hidden");
  if (height === undefined && hidden === undefined) throw invalid("xlsx_set_row_height needs height_pt or hidden");
  const model = parseSheetRows(xml);
  const rows = rowIndexMap(model);
  for (let r = first; r <= last; r += 1) {
    const row = ensureRow(model, rows, r);
    if (height !== undefined) row.open = setOpenAttr(setOpenAttr(row.open, "ht", String(height)), "customHeight", "1");
    if (hidden !== undefined) row.open = setOpenAttr(row.open, "hidden", hidden ? "1" : null);
  }
  parts.write(sheet.path, renderSheetRows(model));
  return layoutChangedOf(sheet);
}
