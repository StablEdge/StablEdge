import { XLSX_CELL_HEIGHT_PX, XLSX_CELL_WIDTH_PX } from "../constants";
import {
  cellRef,
  parseCellRef,
  type XlsxCellBorderSide,
  type XlsxCellStyle,
  type XlsxChart,
  type XlsxMergeRange,
  type XlsxSheet,
} from "../model/xlsxModel";
import type { CSSProperties } from "react";

export type XlsxSelectionRange = {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
};

export function mergeLayout(merges: XlsxMergeRange[]) {
  const byStart = new Map<string, XlsxMergeRange>();
  const covered = new Set<string>();
  for (const merge of merges) {
    byStart.set(merge.startRef.toUpperCase(), merge);
    for (let row = merge.rowIndex; row < merge.rowIndex + merge.rowSpan; row += 1) {
      for (let col = merge.colIndex; col < merge.colIndex + merge.colSpan; col += 1) {
        const ref = cellRef(row, col);
        if (ref !== merge.startRef.toUpperCase()) covered.add(ref);
      }
    }
  }
  return { byStart, covered };
}

export function selectionRange(startRef: string, endRef: string): XlsxSelectionRange | null {
  const start = parseCellRef(startRef);
  const end = parseCellRef(endRef);
  if (!start || !end) return null;
  return {
    minRow: Math.min(start.rowIndex, end.rowIndex),
    maxRow: Math.max(start.rowIndex, end.rowIndex),
    minCol: Math.min(start.colIndex, end.colIndex),
    maxCol: Math.max(start.colIndex, end.colIndex),
  };
}

export function isRefInSelection(ref: string, range: XlsxSelectionRange | null): boolean {
  const address = parseCellRef(ref);
  if (!address || !range) return false;
  return (
    address.rowIndex >= range.minRow &&
    address.rowIndex <= range.maxRow &&
    address.colIndex >= range.minCol &&
    address.colIndex <= range.maxCol
  );
}

export function isRowSelected(
  rowIndex: number,
  range: XlsxSelectionRange | null,
  visibleCols: number,
): boolean {
  if (!range) return false;
  return (
    rowIndex >= range.minRow &&
    rowIndex <= range.maxRow &&
    range.minCol === 0 &&
    range.maxCol >= visibleCols - 1
  );
}

export function isColumnSelected(
  colIndex: number,
  range: XlsxSelectionRange | null,
  visibleRows: number,
): boolean {
  if (!range) return false;
  return (
    colIndex >= range.minCol &&
    colIndex <= range.maxCol &&
    range.minRow === 0 &&
    range.maxRow >= visibleRows - 1
  );
}

export function selectionText(
  range: XlsxSelectionRange | null,
  values: Map<string, string>,
): string {
  if (!range) return "";
  const rows: string[] = [];
  for (let row = range.minRow; row <= range.maxRow; row += 1) {
    const cells: string[] = [];
    for (let col = range.minCol; col <= range.maxCol; col += 1) {
      cells.push(values.get(cellRef(row, col)) ?? "");
    }
    rows.push(cells.join("\t"));
  }
  return rows.join("\n");
}

export function parseClipboardTable(text: string): string[][] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.split("\n").map((row) => row.split("\t"));
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

/**
 * CSS 字体栈：主字体 + 主题东亚字体 + 宋体（SimSun）CJK 兜底。
 * Excel/WPS 对拉丁字体（如 Calibri）里的中文按东亚主题字体回退渲染，
 * 浏览器则回退到系统 UI 字体（微软雅黑），必须显式给出 CJK 回退链。
 */
export function fontStackCss(primary?: string | null, ea?: string | null): string | undefined {
  const quote = (name: string) => (/^[A-Za-z][A-Za-z0-9-]*$/.test(name) ? name : `"${name}"`);
  const names = [...new Set([primary, ea, "SimSun"].filter((n): n is string => Boolean(n)))];
  return names.length > 0 ? names.map(quote).join(", ") : undefined;
}

export function cellContentStyle(
  style: XlsxCellStyle | null,
  eaFont?: string | null,
): CSSProperties {
  const horizontal = style?.horizontalAlign ?? "left";
  const vertical = style?.verticalAlign ?? "center";
  return {
    alignItems: verticalAlign(vertical),
    backgroundColor: style?.backgroundColor ?? undefined,
    color: style?.color ?? undefined,
    display: "flex",
    fontFamily: style?.fontFamily ? fontStackCss(style.fontFamily, eaFont) : undefined,
    fontSize: style?.fontSize ? `${ptToPx(style.fontSize)}px` : undefined,
    fontStyle: style?.italic ? "italic" : undefined,
    fontWeight: style?.bold ? 700 : undefined,
    justifyContent: horizontalAlign(horizontal),
    textAlign: textAlign(horizontal),
    textDecoration:
      [style?.underline ? "underline" : "", style?.strike ? "line-through" : ""]
        .filter(Boolean)
        .join(" ") || undefined,
    whiteSpace: style?.wrapText ? "pre-wrap" : "pre",
    ...borderStyle(style),
  };
}

export function columnSizeList(sheet: XlsxSheet, visibleCols: number): number[] {
  const fallback = sheet.defaultColWidthPx ?? XLSX_CELL_WIDTH_PX;
  return Array.from({ length: visibleCols }, (_, colIndex) => {
    const dimension = (sheet.columnWidths ?? []).find(
      (item) => colIndex >= item.minColIndex && colIndex <= item.maxColIndex,
    );
    return dimension?.widthPx ?? fallback;
  });
}

const WRAP_ROW_MAX_PX = 400;
const CELL_H_PADDING_PX = 16;

/**
 * 换行单元格的行高估算：Excel 对开启 wrapText 且无显式行高的行会自动加高，
 * 生成器产物往往不写 ht，这里按字宽近似（CJK ≈ 字号，拉丁 ≈ 0.55 字号）
 * 折算行数。columnSizes 提供每列像素宽（合并单元格取跨列宽度之和）。
 */
function wrappedRowHeights(sheet: XlsxSheet, columnSizes: number[]): Map<number, number> {
  const heights = new Map<number, number>();
  const mergeByStart = new Map(
    (sheet.merges ?? []).map((merge) => [merge.startRef.toUpperCase(), merge]),
  );
  for (const cell of sheet.cells) {
    if (!cell.style?.wrapText || !cell.value) continue;
    const addr = parseCellRef(cell.ref);
    if (!addr) continue;
    const merge = mergeByStart.get(cell.ref.toUpperCase());
    const colSpan = merge?.colSpan ?? 1;
    let width = 0;
    for (let c = addr.colIndex; c < addr.colIndex + colSpan; c += 1) {
      width += columnSizes[c] ?? XLSX_CELL_WIDTH_PX;
    }
    const available = Math.max(width - CELL_H_PADDING_PX, 8);
    const fontPx = ((cell.style.fontSize ?? sheet.defaultFontSize ?? 11) * 96) / 72;
    let lines = 0;
    for (const segment of cell.value.split("\n")) {
      let segmentWidth = 0;
      for (const ch of segment) {
        segmentWidth += ch.codePointAt(0)! > 0x2e80 ? fontPx : fontPx * 0.55;
      }
      lines += Math.max(Math.ceil(segmentWidth / available), 1);
    }
    const estimated = Math.min(Math.ceil(lines * fontPx * 1.4 + 8), WRAP_ROW_MAX_PX);
    const rowSpan = merge?.rowSpan ?? 1;
    // 跨行合并的换行内容分摊到各行，避免单行被撑到整块高度。
    const perRow = Math.ceil(estimated / rowSpan);
    for (let r = addr.rowIndex; r < addr.rowIndex + rowSpan; r += 1) {
      heights.set(r, Math.max(heights.get(r) ?? 0, perRow));
    }
  }
  return heights;
}

export function rowSizeList(
  sheet: XlsxSheet,
  visibleRows: number,
  columnSizes: number[],
): number[] {
  const fallback = sheet.defaultRowHeightPx ?? XLSX_CELL_HEIGHT_PX;
  const byIndex = new Map((sheet.rowHeights ?? []).map((item) => [item.rowIndex, item.heightPx]));
  const wrapped = wrappedRowHeights(sheet, columnSizes);
  return Array.from({ length: visibleRows }, (_, rowIndex) => {
    const explicit = byIndex.get(rowIndex);
    if (explicit != null) return explicit;
    return Math.max(fallback, wrapped.get(rowIndex) ?? 0);
  });
}

/**
 * 列筛选：filters 为 colIndex → 允许值集合（无键 = 该列不筛选）。
 * 返回可见行索引列表；仅 autoFilter 数据区（表头行之后）参与过滤。
 */
export function visibleRowIndexes(
  totalRows: number,
  sheet: XlsxSheet,
  values: Map<string, string>,
  filters: Map<number, Set<string>>,
): number[] {
  const filter = sheet.autoFilter;
  const rows: number[] = [];
  for (let rowIndex = 0; rowIndex < totalRows; rowIndex += 1) {
    if (!filter || filters.size === 0 || rowIndex <= filter.startRow || rowIndex > filter.endRow) {
      rows.push(rowIndex);
      continue;
    }
    let visible = true;
    for (const [colIndex, allowed] of filters) {
      if (!allowed.has(values.get(cellRef(rowIndex, colIndex)) ?? "")) {
        visible = false;
        break;
      }
    }
    if (visible) rows.push(rowIndex);
  }
  return rows;
}

export interface XlsxChartPlacement {
  chart: XlsxChart;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 把图表锚点（列/行 + 像素偏移）按列宽/行高前缀和换算为网格内像素位置。 */
export function chartPlacements(
  charts: XlsxChart[],
  columnSizes: number[],
  rowSizes: number[],
  originX: number,
  originY: number,
): XlsxChartPlacement[] {
  const prefix = (sizes: number[], count: number, fallback: number) => {
    let sum = 0;
    for (let i = 0; i < count; i += 1) sum += sizes[i] ?? fallback;
    return sum;
  };
  return charts.map((chart) => {
    const { anchor } = chart;
    const left = originX + prefix(columnSizes, anchor.col, XLSX_CELL_WIDTH_PX) + anchor.colOffPx;
    const top = originY + prefix(rowSizes, anchor.row, XLSX_CELL_HEIGHT_PX) + anchor.rowOffPx;
    const right =
      anchor.toCol != null
        ? originX + prefix(columnSizes, anchor.toCol, XLSX_CELL_WIDTH_PX) + (anchor.toColOffPx ?? 0)
        : left + (anchor.widthPx ?? 480);
    const bottom =
      anchor.toRow != null
        ? originY + prefix(rowSizes, anchor.toRow, XLSX_CELL_HEIGHT_PX) + (anchor.toRowOffPx ?? 0)
        : top + (anchor.heightPx ?? 300);
    return {
      chart,
      left,
      top,
      width: Math.max(right - left, 160),
      height: Math.max(bottom - top, 120),
    };
  });
}

/** autoFilter 某列在数据区内的去重值（保持首次出现顺序）。 */
export function filterColumnValues(
  sheet: XlsxSheet,
  values: Map<string, string>,
  colIndex: number,
): string[] {
  const filter = sheet.autoFilter;
  if (!filter) return [];
  const seen = new Set<string>();
  for (let rowIndex = filter.startRow + 1; rowIndex <= filter.endRow; rowIndex += 1) {
    seen.add(values.get(cellRef(rowIndex, colIndex)) ?? "");
  }
  return [...seen];
}

function ptToPx(points: number): number {
  return Math.round(((points * 96) / 72) * 10) / 10;
}

function borderStyle(style: XlsxCellStyle | null): CSSProperties {
  return {
    borderTop: borderSideStyle(style?.border?.top ?? null),
    borderRight: borderSideStyle(style?.border?.right ?? null),
    borderBottom: borderSideStyle(style?.border?.bottom ?? null),
    borderLeft: borderSideStyle(style?.border?.left ?? null),
  };
}

function borderSideStyle(side: XlsxCellBorderSide | null): string | undefined {
  if (!side) return undefined;
  return `${borderWidth(side.style)} ${borderCssStyle(side.style)} ${side.color ?? "currentColor"}`;
}

function borderWidth(style: string): string {
  if (
    style === "medium" ||
    style === "mediumDashed" ||
    style === "mediumDashDot" ||
    style === "mediumDashDotDot"
  ) {
    return "2px";
  }
  if (style === "thick") return "3px";
  if (style === "hair") return "1px";
  return "1px";
}

function borderCssStyle(style: string): string {
  if (style.includes("Dash") || style === "dashed") return "dashed";
  if (style === "dotted" || style === "hair") return "dotted";
  if (style === "double") return "double";
  return "solid";
}

function horizontalAlign(value: string): CSSProperties["justifyContent"] {
  if (value === "center") return "center";
  if (value === "right") return "flex-end";
  return "flex-start";
}

function textAlign(value: string): CSSProperties["textAlign"] {
  if (value === "center") return "center";
  if (value === "right") return "right";
  return "left";
}

function verticalAlign(value: string): CSSProperties["alignItems"] {
  if (value === "top") return "flex-start";
  if (value === "bottom") return "flex-end";
  return "center";
}
