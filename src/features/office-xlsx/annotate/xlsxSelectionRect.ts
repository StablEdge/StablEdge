/**
 * 旧网格（DOM）选区的屏幕矩形：选区工具栏贴着它的下沿浮出。
 * 先取四个角的格子；角被合并区盖住或被筛选藏掉时，退回扫一遍网格里已渲染的格子，
 * 取落在选区里的那些的外接框。都找不到（整块不在已渲染范围里）返回 null，调用方不显示工具栏。
 */
import { cellRef, parseCellRef } from "../model/xlsxModel";
import type { XlsxSelectionRange } from "../ui/xlsxGridUtils";

/** 与 XlsxGridCells 里格子的 data 属性一致。 */
export const XLSX_CELL_REF_ATTR = "data-xlsx-ref";

export type XlsxRect = { left: number; top: number; right: number; bottom: number };

function cellElement(grid: ParentNode, ref: string): Element | null {
  return grid.querySelector(`[${XLSX_CELL_REF_ATTR}="${ref}"]`);
}

function union(a: XlsxRect | null, b: DOMRect): XlsxRect {
  if (!a) return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

function inRange(ref: string, range: XlsxSelectionRange): boolean {
  const pos = parseCellRef(ref);
  return (
    !!pos &&
    pos.rowIndex >= range.minRow &&
    pos.rowIndex <= range.maxRow &&
    pos.colIndex >= range.minCol &&
    pos.colIndex <= range.maxCol
  );
}

function scanRect(grid: ParentNode, range: XlsxSelectionRange): XlsxRect | null {
  let rect: XlsxRect | null = null;
  for (const el of grid.querySelectorAll(`[${XLSX_CELL_REF_ATTR}]`)) {
    const ref = el.getAttribute(XLSX_CELL_REF_ATTR);
    if (ref && inRange(ref, range)) rect = union(rect, el.getBoundingClientRect());
  }
  return rect;
}

/** 选区在视口里的外接矩形（clientX / clientY 坐标）。 */
export function xlsxSelectionRect(grid: ParentNode, range: XlsxSelectionRange): XlsxRect | null {
  const corners = [
    cellRef(range.minRow, range.minCol),
    cellRef(range.minRow, range.maxCol),
    cellRef(range.maxRow, range.minCol),
    cellRef(range.maxRow, range.maxCol),
  ].map((ref) => cellElement(grid, ref));
  if (corners.some((el) => !el)) return scanRect(grid, range);
  let rect: XlsxRect | null = null;
  for (const el of corners) if (el) rect = union(rect, el.getBoundingClientRect());
  return rect;
}
