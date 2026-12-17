/**
 * 右键前先定选区（同 Excel）：点在当前选区里就沿用；点在外面就先选中那一格 / 那一行 / 那一列。
 * 网格的 dispatch 是异步落地的，所以这里直接算出菜单要用的活动块，不回读 api.selection()。
 */
import type { XlsxRange, XlsxSheetLayout } from "../../../generated/commands";
import { BLOCK_PENDING } from "../data/blockCacheTypes";
import type {
  XlsxCellPos,
  XlsxSelection,
  XlsxSelectionAction,
} from "../interaction/selectionTypes";
import type { XlsxGridApi, XlsxHit } from "../ui/gridTypes";
import { activeRangeOf, type XlsxCellKind } from "./toolActions";
import { XLSX_MENU_DIVIDER, type XlsxMenuEntry, type XlsxMenuTarget } from "./toolTypes";

export type XlsxMenuSelection = {
  target: XlsxMenuTarget;
  range: XlsxRange;
  active: XlsxCellPos;
  /** 非空时先发给网格，让选区跟菜单一致。 */
  dispatch: XlsxSelectionAction | null;
};

const contains = (r: XlsxRange, row: number, col: number) =>
  row >= r.r0 && row <= r.r1 && col >= r.c0 && col <= r.c1;

export function menuSelectionForHit(
  selection: XlsxSelection,
  hit: XlsxHit,
  bounds: { rowCount: number; colCount: number },
): XlsxMenuSelection | null {
  const current = activeRangeOf(selection);
  const lastRow = Math.max(0, bounds.rowCount - 1);
  const lastCol = Math.max(0, bounds.colCount - 1);
  const keep = (target: XlsxMenuTarget): XlsxMenuSelection => ({
    target,
    range: current,
    active: selection.active,
    dispatch: null,
  });
  switch (hit.area) {
    case "cell": {
      if (selection.ranges.some((r) => contains(r, hit.row, hit.col))) return keep("cell");
      const pos = { row: hit.row, col: hit.col };
      return {
        target: "cell",
        range: { r0: pos.row, c0: pos.col, r1: pos.row, c1: pos.col },
        active: pos,
        dispatch: { type: "click", pos, shift: false, ctrl: false },
      };
    }
    case "rowHeader": {
      const whole = selection.mode === "rows" || selection.mode === "all";
      if (whole && hit.row >= current.r0 && hit.row <= current.r1) return keep("rowHeader");
      return {
        target: "rowHeader",
        range: { r0: hit.row, c0: 0, r1: hit.row, c1: lastCol },
        active: { row: hit.row, col: 0 },
        dispatch: { type: "selectRows", from: hit.row, to: hit.row },
      };
    }
    case "colHeader": {
      const whole = selection.mode === "cols" || selection.mode === "all";
      if (whole && hit.col >= current.c0 && hit.col <= current.c1) return keep("colHeader");
      return {
        target: "colHeader",
        range: { r0: 0, c0: hit.col, r1: lastRow, c1: hit.col },
        active: { row: 0, col: hit.col },
        dispatch: { type: "selectCols", from: hit.col, to: hit.col },
      };
    }
    case "corner":
      return {
        target: "cell",
        range: { r0: 0, c0: 0, r1: lastRow, c1: lastCol },
        active: { row: 0, col: 0 },
        dispatch: { type: "selectAll" },
      };
    default:
      // 对象 / 筛选按钮的右键归批 4 / 批 2。
      return null;
  }
}

/** 菜单执行时按它算：右键时定下的选区（网格的 dispatch 可能还没落地）。 */
export function menuSelectionOf(picked: XlsxMenuSelection): XlsxSelection {
  const mode =
    picked.target === "rowHeader" ? "rows" : picked.target === "colHeader" ? "cols" : "cells";
  return {
    ranges: [picked.range],
    activeRange: 0,
    active: picked.active,
    anchor: picked.active,
    mode,
    object: null,
  };
}

/** 没接剪贴板时把剪切 / 复制 / 粘贴置灰。 */
export function disableClipboard(entries: XlsxMenuEntry[]): XlsxMenuEntry[] {
  return entries.map((entry) =>
    entry === XLSX_MENU_DIVIDER
      ? entry
      : {
          ...entry,
          disabled: entry.disabled || entry.action?.type === "clipboard",
          children: entry.children ? disableClipboard(entry.children) : undefined,
        },
  );
}

/** 只看已加载的块；没加载、空串都算空。 */
export function cellKindOf(api: XlsxGridApi, row: number, col: number): XlsxCellKind {
  const cell = api.cellAt({ row, col });
  if (!cell || cell === BLOCK_PENDING) return "empty";
  if (!cell.f && cell.v === "" && cell.t === "s") return "empty";
  if (cell.t === "s") return "text";
  if (cell.t === "n" || cell.t === "d") return "number";
  return "other";
}

/** 格子的显示值（未加载当空）。 */
export function cellTextAt(api: XlsxGridApi, row: number, col: number): string {
  const cell = api.cellAt({ row, col });
  return cell && cell !== BLOCK_PENDING ? cell.v : "";
}

export function colWidthPxAt(layout: XlsxSheetLayout, col: number): number {
  const hit = layout.colWidths.find((w) => col >= w.minColIndex && col <= w.maxColIndex);
  return hit?.widthPx ?? layout.defaultColWidthPx;
}

export function rowHeightPxAt(layout: XlsxSheetLayout, row: number): number {
  return layout.rowHeights.find((h) => h.rowIndex === row)?.heightPx ?? layout.defaultRowHeightPx;
}
