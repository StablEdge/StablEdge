/**
 * 单张表的布局（设计附录 A.1 的 XlsxSheetLayout，不含 objects，objects 由入口另取）。
 * 行相关（行数、行高、隐藏行、每行末格）来自行索引；列宽、冻结、网格线读 `<sheetData>` 之前的部分，
 * 合并、筛选读之后的部分，不碰行数据本身。
 * 条件格式不走布局：命中由 xlsx-session-cf.mjs 在取块时逐格算好填进 block.cf，所以这里的规则恒为空。
 */

import { sessionHooks } from "./xlsx-session-hooks.mjs";
import { sheetRowIndex } from "./xlsx-session-rows.mjs";
import { sheetSource } from "./xlsx-session-source.mjs";
import { MAX_DIGIT_WIDTH_PX, columnWidthPx, rowHeightPx } from "./xlsx-styles-read.mjs";
import { autoFilterRange, mergeRanges } from "./xlsx.mjs";
import { attr, splitCellRef } from "./xlsx-xml.mjs";

/** 文件没写默认行高时用 Excel 的默认值 15pt。 */
const FALLBACK_ROW_HEIGHT_PT = 15;
/** 没写 baseColWidth 时 Excel 用 8 个字符。 */
const FALLBACK_BASE_COL_WIDTH_CHARS = 8;
/** 默认列宽 = baseColWidth 个数字宽 + 两侧边距 4px + 网格线 1px，再向上取到 8px 的倍数（8 字符 → 64px）。 */
const DEFAULT_COL_PADDING_PX = 5;
const DEFAULT_COL_WIDTH_STEP_PX = 8;
const FROZEN_STATES = new Set(["frozen", "frozenSplit"]);
const FALSE_VALUES = new Set(["0", "false"]);

function toSpans(sorted) {
  const spans = [];
  for (const index of sorted) {
    const last = spans[spans.length - 1];
    if (last && index <= last.end + 1) last.end = Math.max(last.end, index);
    else spans.push({ start: index, end: index });
  }
  return spans;
}

function sheetDefaults(head) {
  const fmt = head.match(/<sheetFormatPr\b[^>]*\/?>/)?.[0] ?? "";
  const base = Number(attr(fmt, "baseColWidth")) || FALLBACK_BASE_COL_WIDTH_CHARS;
  const fromBase =
    Math.ceil((base * MAX_DIGIT_WIDTH_PX + DEFAULT_COL_PADDING_PX) / DEFAULT_COL_WIDTH_STEP_PX) * DEFAULT_COL_WIDTH_STEP_PX;
  return {
    defaultRowHeightPx: rowHeightPx(attr(fmt, "defaultRowHeight") || FALLBACK_ROW_HEIGHT_PT),
    defaultColWidthPx: columnWidthPx(attr(fmt, "defaultColWidth")) ?? fromBase,
  };
}

function columns(head) {
  const colWidths = [];
  const hidden = [];
  for (const match of head.matchAll(/<col\b[^>]*\/?>/g)) {
    const min = Math.max(0, Number(attr(match[0], "min")) - 1);
    const max = Math.max(min, Number(attr(match[0], "max")) - 1);
    const widthPx = columnWidthPx(attr(match[0], "width"));
    if (widthPx) colWidths.push({ minColIndex: min, maxColIndex: max, widthPx });
    if (attr(match[0], "hidden") === "1" || attr(match[0], "hidden") === "true") hidden.push({ start: min, end: max });
  }
  return { colWidths, hiddenCols: hidden.sort((a, b) => a.start - b.start) };
}

function sheetView(head) {
  const view = head.match(/<sheetView\b[^>]*?(?:\/>|>[\s\S]*?<\/sheetView>)/)?.[0] ?? "";
  const open = view.match(/^<sheetView\b[^>]*>/)?.[0] ?? "";
  const pane = view.match(/<pane\b[^>]*\/?>/)?.[0] ?? "";
  const showGridLines = !FALSE_VALUES.has(attr(open, "showGridLines"));
  if (!pane || !FROZEN_STATES.has(attr(pane, "state"))) return { freeze: null, showGridLines };
  const rows = Math.max(0, Math.floor(Number(attr(pane, "ySplit")) || 0));
  const cols = Math.max(0, Math.floor(Number(attr(pane, "xSplit")) || 0));
  if (!rows && !cols) return { freeze: null, showGridLines };
  const topLeft = splitCellRef(attr(pane, "topLeftCell"));
  return {
    freeze: { rows, cols, topRow: topLeft ? Math.max(rows, topLeft.row - 1) : rows, leftCol: topLeft ? Math.max(cols, topLeft.col) : cols },
    showGridLines,
  };
}

/** @returns {object} XlsxSheetLayout（objects 为空数组，入口填） */
export function buildSheetLayout(session, sheetId) {
  const source = sheetSource(session, sheetId);
  const index = sheetRowIndex(session, sheetId);
  const head = source.slice(0, index.bounds.start).toString("utf8");
  const tail = source.slice(index.dataEnd, source.byteLength).toString("utf8");
  const defaults = sheetDefaults(head);
  const merges = mergeRanges(tail);
  const extent = sessionHooks.overlayExtent(session, sheetId);
  let maxRow = Math.max(index.maxRow, extent?.maxRow ?? -1);
  let maxCol = Math.max(index.maxCol, extent?.maxCol ?? -1);
  for (const merge of merges) {
    maxRow = Math.max(maxRow, merge.rowIndex + merge.rowSpan - 1);
    maxCol = Math.max(maxCol, merge.colIndex + merge.colSpan - 1);
  }
  const rowHeights = index.heights
    .map(({ row, pt }) => ({ rowIndex: row, heightPx: rowHeightPx(pt) }))
    .filter((item) => item.heightPx && item.heightPx !== defaults.defaultRowHeightPx);
  return {
    sheetId,
    rev: session.rev,
    rowCount: maxRow + 1,
    colCount: maxCol + 1,
    ...defaults,
    ...columns(head),
    rowHeights,
    hiddenRows: toSpans(index.hiddenRows),
    merges,
    ...sheetView(head),
    autoFilter: autoFilterRange(tail),
    conditionalFormats: [],
    objects: [],
  };
}
