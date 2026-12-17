/**
 * xlsx_set_range_style（样式补丁）与 xlsx_copy_range_style（粘贴格式 / 格式刷）。
 * 区域里不存在的格补成只带样式的空格；样式条目经 xlsx-style-book.mjs 去重追加。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { NO_LAYOUT_CHANGE, readSheetXml, resolveSheet } from "./xlsx-op-parts.mjs";
import { MAX_COL, MAX_ROW } from "./xlsx-ref-shift.mjs";
import {
  cellStyleIndex,
  ensureRow,
  parseBox,
  parseSheetRows,
  renderSheetRows,
  rowCell,
  rowIndexMap,
  withCellStyle,
} from "./xlsx-sheet-rows.mjs";
import { loadStyleBook, patchXf, saveStyleBook } from "./xlsx-style-book.mjs";

/** 一次最多改这么多格：超了多半是误把整列整行当区域，补空格会让文件暴涨。 */
export const MAX_STYLED_CELLS = 200000;
const STYLE_KEYS = Object.freeze([
  "bold",
  "italic",
  "underline",
  "strike",
  "font_name",
  "font_size_pt",
  "font_color",
  "fill_color",
  "h_align",
  "v_align",
  "wrap_text",
  "num_fmt",
  "border",
]);
const H_ALIGNS = new Set(["general", "left", "center", "right", "justify"]);
const V_ALIGNS = new Set(["top", "center", "bottom"]);
const BORDER_PRESETS = new Set(["none", "all", "outside", "top", "bottom", "left", "right"]);

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

/** 去掉 null / 未知字段，校验枚举；一个字段都没给视为不合法。 */
export function normalizeStylePatch(raw) {
  const style = {};
  for (const key of STYLE_KEYS) if (raw?.[key] !== undefined && raw[key] !== null) style[key] = raw[key];
  if (Object.keys(style).length === 0) throw invalid("style must set at least one field");
  if (style.h_align !== undefined && !H_ALIGNS.has(style.h_align)) throw invalid(`invalid h_align: ${style.h_align}`);
  if (style.v_align !== undefined && !V_ALIGNS.has(style.v_align)) throw invalid(`invalid v_align: ${style.v_align}`);
  if (style.border !== undefined && !BORDER_PRESETS.has(style.border)) throw invalid(`invalid border: ${style.border}`);
  return style;
}

/** 边框预设 → 这一格四条边的设置（true 加细线、false 清掉、undefined 不动）。 */
export function borderSides(preset, box, row, col) {
  if (preset === undefined) return undefined;
  if (preset === "none") return { left: false, right: false, top: false, bottom: false };
  if (preset === "all") return { left: true, right: true, top: true, bottom: true };
  const edge = {
    top: row === box.top,
    bottom: row === box.bottom,
    left: col === box.left,
    right: col === box.right,
  };
  if (preset === "outside") {
    const pick = (on) => (on ? true : undefined);
    return { top: pick(edge.top), bottom: pick(edge.bottom), left: pick(edge.left), right: pick(edge.right) };
  }
  return edge[preset] ? { [preset]: true } : undefined;
}

function checkSize(box) {
  const cells = (box.bottom - box.top + 1) * (box.right - box.left + 1);
  if (cells > MAX_STYLED_CELLS) throw invalid(`range has ${cells} cells; at most ${MAX_STYLED_CELLS} per op`);
}

function loadSheetModel(parts, ctx, sheetRef) {
  const sheet = resolveSheet(parts, ctx, sheetRef);
  return { sheet, model: parseSheetRows(readSheetXml(parts, sheet)) };
}

/** 对区域每格调用 nextStyle(currentIndex, row, col) 换样式索引。 */
function restyleBox(model, box, nextStyle) {
  const rows = rowIndexMap(model);
  for (let r = box.top; r <= box.bottom; r += 1) {
    const row = ensureRow(model, rows, r);
    for (let c = box.left; c <= box.right; c += 1) {
      const cell = rowCell(row, c, true);
      const next = nextStyle(cellStyleIndex(cell.xml), r, c);
      if (next !== cellStyleIndex(cell.xml)) cell.xml = withCellStyle(cell.xml, next);
    }
  }
}

/** 执行 xlsx_set_range_style（注册表处理器，scope = "parts"）。 */
export function setRangeStyle(parts, op, ctx) {
  const style = normalizeStylePatch(op?.style);
  const { sheet, model } = loadSheetModel(parts, ctx, op?.sheet_id);
  const box = parseBox(op?.range, MAX_ROW, MAX_COL);
  checkSize(box);
  const book = loadStyleBook(parts);
  const cache = new Map();
  restyleBox(model, box, (current, r, c) => {
    const sides = borderSides(style.border, box, r, c);
    const key = `${current}|${JSON.stringify(sides ?? null)}`;
    if (!cache.has(key)) cache.set(key, patchXf(book, current, style, sides));
    return cache.get(key);
  });
  saveStyleBook(parts, book);
  parts.write(sheet.path, renderSheetRows(model));
  return NO_LAYOUT_CHANGE;
}

function styleGrid(model, box) {
  const rows = rowIndexMap(model);
  const grid = [];
  for (let r = box.top; r <= box.bottom; r += 1) {
    const row = rows.get(r);
    const line = [];
    for (let c = box.left; c <= box.right; c += 1) {
      const cell = row ? rowCell(row, c, false) : null;
      line.push(cell ? cellStyleIndex(cell.xml) : 0);
    }
    grid.push(line);
  }
  return grid;
}

/**
 * 执行 xlsx_copy_range_style：源区域样式按自身大小平铺到目标区域（目标比源小就截取）。
 * 先读出源样式再写目标，源和目标重叠也不会读到半途改过的值。
 */
export function copyRangeStyle(parts, op, ctx) {
  const target = loadSheetModel(parts, ctx, op?.sheet_id);
  const sourceRef = op?.source_sheet_id ?? op?.sheet_id;
  const sourceSheet = resolveSheet(parts, ctx, sourceRef);
  const source = sourceSheet.sheetId === target.sheet.sheetId ? target : loadSheetModel(parts, ctx, sourceRef);
  const sourceBox = parseBox(op?.source_range, MAX_ROW, MAX_COL);
  const targetBox = parseBox(op?.target_range, MAX_ROW, MAX_COL);
  checkSize(sourceBox);
  checkSize(targetBox);
  const grid = styleGrid(source.model, sourceBox);
  const height = grid.length;
  const width = grid[0].length;
  restyleBox(target.model, targetBox, (_current, r, c) => grid[(r - targetBox.top) % height][(c - targetBox.left) % width]);
  parts.write(target.sheet.path, renderSheetRows(target.model));
  return NO_LAYOUT_CHANGE;
}
