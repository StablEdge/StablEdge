/**
 * Canvas 编辑器的选区 → 工具栏要的东西：office 引用（与旧网格同一套 locator）和屏幕矩形。
 * 多块选区（Ctrl 多选）只取活动块，与 Excel 名称框一致。
 */
import type { XlsxRange } from "../../../generated/commands";
import type { XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxGridApi } from "../ui/gridTypes";
import type { XlsxSelectionRange } from "../ui/xlsxGridUtils";
import type { XlsxRect } from "./xlsxSelectionRect";
import type { XlsxRangeLocator } from "./xlsxSelectionRef";

export function canvasActiveRange(selection: XlsxSelection): XlsxRange | null {
  if (selection.object) return null;
  return selection.ranges[selection.activeRange] ?? null;
}

export function canvasRangeToSelection(range: XlsxRange): XlsxSelectionRange {
  return { minRow: range.r0, maxRow: range.r1, minCol: range.c0, maxCol: range.c1 };
}

export function canvasSelectionLocator(
  selection: XlsxSelection,
  sheet: { sheetId: string; name: string },
): XlsxRangeLocator | null {
  const range = canvasActiveRange(selection);
  if (!range) return null;
  const single = range.r0 === range.r1 && range.c0 === range.c1;
  const mode =
    selection.mode === "rows"
      ? "row"
      : selection.mode === "cols"
        ? "column"
        : single
          ? "cell"
          : "range";
  return {
    kind: "xlsx",
    sheetId: sheet.sheetId,
    sheetName: sheet.name,
    mode,
    startRow: range.r0 + 1,
    startCol: range.c0 + 1,
    endRow: range.r1 + 1,
    endCol: range.c1 + 1,
  };
}

function rangeCorners(range: XlsxRange) {
  return [
    { row: range.r0, col: range.c0 },
    { row: range.r0, col: range.c1 },
    { row: range.r1, col: range.c0 },
    { row: range.r1, col: range.c1 },
  ];
}

/**
 * 活动块是不是只有一个格子（合并格算一个：四个角取到的都是同一块）。整行 / 整列选区不算。
 * 选区工具栏只在选中两格以上时弹，单击格子（挪光标、准备输入）不弹。
 */
export function canvasIsSingleCell(api: XlsxGridApi, selection: XlsxSelection): boolean {
  const range = canvasActiveRange(selection);
  if (!range || selection.mode !== "cells") return false;
  if (range.r0 === range.r1 && range.c0 === range.c1) return true;
  const block = api.cellRect(selection.active);
  if (!block) return false;
  return rangeCorners(range).every((pos) => {
    const rect = api.cellRect(pos);
    return (
      !!rect && rect.x === block.x && rect.y === block.y && rect.w === block.w && rect.h === block.h
    );
  });
}

/**
 * 活动块在视口里的外接矩形（clientX / clientY）。cellRect 是网格容器坐标、滚出可见区给 null：
 * 只取能看见的角；四个角都看不见（整块滚出去了）返回 null，调用方不显示工具栏。
 */
export function canvasSelectionRect(api: XlsxGridApi, selection: XlsxSelection): XlsxRect | null {
  const range = canvasActiveRange(selection);
  const root = api.rootElement();
  if (!range || !root) return null;
  const origin = root.getBoundingClientRect();
  let rect: XlsxRect | null = null;
  for (const pos of rangeCorners(range)) {
    const cell = api.cellRect(pos);
    if (!cell) continue;
    const left = origin.left + cell.x;
    const top = origin.top + cell.y;
    const next = { left, top, right: left + cell.w, bottom: top + cell.h };
    rect = rect
      ? {
          left: Math.min(rect.left, next.left),
          top: Math.min(rect.top, next.top),
          right: Math.max(rect.right, next.right),
          bottom: Math.max(rect.bottom, next.bottom),
        }
      : next;
  }
  return rect;
}
