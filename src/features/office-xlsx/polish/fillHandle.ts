/**
 * 填充柄（批 4）的纯函数：手柄位置与命中、拖到某格时的目标、要发的 op。
 * 序列推断在 worker（xlsx-op-fill.mjs，Agent 和人工共用），前端只发 xlsx_fill_range{source,target}。
 * 照 Excel：
 * - 拖出选区：按行、列两个方向里超出更多的那个延伸（一样多时按行），只朝一个方向。
 * - 拖回选区里：把指针之后的行（或列）清空，选区收到指针所在行（列）。
 * - 松手时按着 Ctrl：单个数字按 +1 递增（mode=series），否则自动推断。
 */
import type { OfficeOp } from "../../../generated/commands";
import { rangeText, rangeValuesOp, type XlsxRangeValuesOp } from "../data/editOps";
import type { XlsxCellPos, XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxRect } from "../ui/gridTypes";
import { XLSX_FILL_MODE, XLSX_OP_FILL_RANGE } from "./constants";
import type { XlsxRangeLike } from "./rangeTypes";

export type XlsxFillRangeOp = Extract<OfficeOp, { kind: typeof XLSX_OP_FILL_RANGE }>;

export type XlsxFillDrag =
  | { kind: "none" }
  /** 目标区（含源区），新填的是目标区减源区。 */
  | { kind: "extend"; target: XlsxRangeLike }
  /** 要清空的那一截和清空后剩下的选区。 */
  | { kind: "clear"; clear: XlsxRangeLike; keep: XlsxRangeLike };

const NO_FILL: XlsxFillDrag = { kind: "none" };
const HALF = 2;

/** 可以拖填充柄的选区：只有一块格子选区，没选中对象。整行、整列、全选不给手柄。 */
export function fillSource(sel: XlsxSelection): XlsxRangeLike | null {
  if (sel.object || sel.ranges.length !== 1 || sel.mode !== "cells") return null;
  return sel.ranges[0] ?? null;
}

/** 手柄方块：中心在选区右下角（cornerRect 是右下角那一格的矩形，合并格给整块）。 */
export function fillHandleRect(cornerRect: XlsxRect, size: number): XlsxRect {
  return {
    x: cornerRect.x + cornerRect.w - size / HALF,
    y: cornerRect.y + cornerRect.h - size / HALF,
    w: size,
    h: size,
  };
}

export function rectContainsPoint(rect: XlsxRect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

function overshoot(pos: number, lo: number, hi: number): number {
  if (pos > hi) return pos - hi;
  if (pos < lo) return lo - pos;
  return 0;
}

/** 指针在 pos 这一格时的填充目标。 */
export function fillDragAt(source: XlsxRangeLike, pos: XlsxCellPos): XlsxFillDrag {
  const rowOver = overshoot(pos.row, source.r0, source.r1);
  const colOver = overshoot(pos.col, source.c0, source.c1);
  if (rowOver > 0 || colOver > 0) {
    if (rowOver >= colOver) {
      const target = {
        ...source,
        r0: Math.min(source.r0, pos.row),
        r1: Math.max(source.r1, pos.row),
      };
      return { kind: "extend", target };
    }
    const target = {
      ...source,
      c0: Math.min(source.c0, pos.col),
      c1: Math.max(source.c1, pos.col),
    };
    return { kind: "extend", target };
  }
  const rowBack = source.r1 - pos.row;
  const colBack = source.c1 - pos.col;
  if (rowBack === 0 && colBack === 0) return NO_FILL;
  if (rowBack >= colBack) {
    return {
      kind: "clear",
      clear: { ...source, r0: pos.row + 1 },
      keep: { ...source, r1: pos.row },
    };
  }
  return {
    kind: "clear",
    clear: { ...source, c0: pos.col + 1 },
    keep: { ...source, c1: pos.col },
  };
}

export type XlsxFillPlan = {
  ops: (XlsxFillRangeOp | XlsxRangeValuesOp)[];
  /** 提交成功后选区收成这一块。 */
  select: XlsxRangeLike;
};

/** 拖完要发的 op；什么都不变时返回 null。series = 松手时按着 Ctrl。 */
export function fillPlan(
  sheetId: string,
  source: XlsxRangeLike,
  drag: XlsxFillDrag,
  series: boolean,
): XlsxFillPlan | null {
  if (drag.kind === "none") return null;
  if (drag.kind === "clear") {
    return { ops: [rangeValuesOp(sheetId, drag.clear, [[""]])], select: drag.keep };
  }
  const op: XlsxFillRangeOp = {
    kind: XLSX_OP_FILL_RANGE,
    sheet_id: sheetId,
    source: rangeText(source),
    target: rangeText(drag.target),
    mode: series ? XLSX_FILL_MODE.SERIES : XLSX_FILL_MODE.AUTO,
  };
  return { ops: [op], select: drag.target };
}

/** 选区收成 range（活动格放左上角，照 Excel 填完后的样子）。 */
export function selectionOfRange(range: XlsxRangeLike): XlsxSelection {
  const corner = { row: range.r0, col: range.c0 };
  return {
    ranges: [range],
    activeRange: 0,
    active: corner,
    anchor: corner,
    mode: "cells",
    object: null,
  };
}
