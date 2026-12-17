/**
 * 选区归约（设计附录 A.3，批 1）：纯函数，合并格自动扩成整块、跳过隐藏行列、夹在表格范围内。
 * 规则（A.8「11-19 18:4x」）：
 * - click 带 ctrl 也按普通点击（Ctrl 多选区由批 4 用 selectRows/Cols append 或 set 发起）；
 * - drag、Shift+点击、Shift+方向键只改活动块：cells 模式从 anchor 扩到 pos 并按合并格扩，rows / cols 模式取整行 / 整列；
 * - 不带 Shift 的动作一律收成单块；selectRows / selectCols 带 append 时在末尾追加一块。
 * Ctrl+方向键：ctx.edge 返回 null（块没到）时不动，由调用方走 query{kind:"edge"} 后 dispatch set。
 */
import type { XlsxDir, XlsxRange, XlsxSpan } from "../../../generated/commands";
import type {
  XlsxCellPos,
  XlsxSelection,
  XlsxSelectionAction,
  XlsxSelectionContext,
  XlsxSelectionMode,
} from "./selectionTypes";

const ORIGIN: XlsxCellPos = { row: 0, col: 0 };
/** 合并格扩块时最多看这么多个边上的格（超大选区不再逐格查合并区）。 */
const MERGE_EXPAND_MAX_EDGE_CELLS = 20_000;

export function initialSelection(pos: XlsxCellPos = ORIGIN): XlsxSelection {
  return {
    ranges: [{ r0: pos.row, c0: pos.col, r1: pos.row, c1: pos.col }],
    activeRange: 0,
    active: pos,
    anchor: pos,
    mode: "cells",
    object: null,
  };
}

function inSpans(spans: XlsxSpan[], index: number): boolean {
  return spans.some((span) => span.start <= index && index <= span.end);
}

function clampPos(pos: XlsxCellPos, ctx: XlsxSelectionContext): XlsxCellPos {
  return {
    row: Math.max(0, Math.min(ctx.rowCount - 1, pos.row)),
    col: Math.max(0, Math.min(ctx.colCount - 1, pos.col)),
  };
}

/** 从 index 往 step 方向走 count 个可见行（列），到头停在最后一个可见的。 */
function stepVisible(
  index: number,
  step: number,
  count: number,
  limit: number,
  hidden: XlsxSpan[],
): number {
  let at = index;
  let left = count;
  for (let next = index + step; next >= 0 && next < limit && left > 0; next += step) {
    if (inSpans(hidden, next)) continue;
    at = next;
    left -= 1;
  }
  return at;
}

function firstVisible(limit: number, hidden: XlsxSpan[]): number {
  for (let i = 0; i < limit; i += 1) if (!inSpans(hidden, i)) return i;
  return 0;
}

function cellRange(pos: XlsxCellPos, ctx: XlsxSelectionContext): XlsxRange {
  return ctx.mergeAt(pos) ?? { r0: pos.row, r1: pos.row, c0: pos.col, c1: pos.col };
}

/** 合并区落进选区边上就把选区扩到盖住它，直到不再变（Excel 行为）。 */
function expandMerges(range: XlsxRange, ctx: XlsxSelectionContext): XlsxRange {
  let out = { ...range };
  for (let changed = true; changed; ) {
    changed = false;
    const edgeCells = 2 * (out.r1 - out.r0 + 1) + 2 * (out.c1 - out.c0 + 1);
    if (edgeCells > MERGE_EXPAND_MAX_EDGE_CELLS) return out;
    const probe = (row: number, col: number) => {
      const merge = ctx.mergeAt({ row, col });
      if (!merge) return;
      const next = {
        r0: Math.min(out.r0, merge.r0),
        r1: Math.max(out.r1, merge.r1),
        c0: Math.min(out.c0, merge.c0),
        c1: Math.max(out.c1, merge.c1),
      };
      if (next.r0 !== out.r0 || next.r1 !== out.r1 || next.c0 !== out.c0 || next.c1 !== out.c1) {
        out = next;
        changed = true;
      }
    };
    for (let c = out.c0; c <= out.c1; c += 1) {
      probe(out.r0, c);
      probe(out.r1, c);
    }
    for (let r = out.r0; r <= out.r1; r += 1) {
      probe(r, out.c0);
      probe(r, out.c1);
    }
  }
  return out;
}

/** 按模式从 anchor 扩到 pos 的块。 */
function spanRange(
  anchor: XlsxCellPos,
  pos: XlsxCellPos,
  mode: XlsxSelectionMode,
  ctx: XlsxSelectionContext,
): XlsxRange {
  const rows = { r0: Math.min(anchor.row, pos.row), r1: Math.max(anchor.row, pos.row) };
  const cols = { c0: Math.min(anchor.col, pos.col), c1: Math.max(anchor.col, pos.col) };
  if (mode === "all") return { r0: 0, r1: ctx.rowCount - 1, c0: 0, c1: ctx.colCount - 1 };
  if (mode === "rows") return { ...rows, c0: 0, c1: ctx.colCount - 1 };
  if (mode === "cols") return { r0: 0, r1: ctx.rowCount - 1, ...cols };
  return expandMerges(expandMerges({ ...rows, ...cols }, ctx), ctx);
}

/** 只改活动块，其余块不动；active / anchor 不变。 */
function extendTo(sel: XlsxSelection, pos: XlsxCellPos, ctx: XlsxSelectionContext): XlsxSelection {
  const target = clampPos(pos, ctx);
  const mode = sel.mode === "all" ? "cells" : sel.mode;
  const ranges = sel.ranges.slice();
  ranges[sel.activeRange] = spanRange(sel.anchor, target, mode, ctx);
  return { ...sel, ranges, mode, object: null };
}

/** 收成单块：活动格落在合并区里时取合并区左上格。 */
function collapseTo(pos: XlsxCellPos, ctx: XlsxSelectionContext): XlsxSelection {
  const range = cellRange(clampPos(pos, ctx), ctx);
  return { ...initialSelection({ row: range.r0, col: range.c0 }), ranges: [range] };
}

/** Shift 扩展时移动的那一角：活动块里和 anchor 相对的角（anchor 在下 / 右边时取上 / 左边）。 */
export function movingCorner(sel: XlsxSelection): XlsxCellPos {
  const range = sel.ranges[sel.activeRange];
  if (!range) return sel.active;
  return {
    row: sel.anchor.row >= range.r1 && range.r1 > range.r0 ? range.r0 : range.r1,
    col: sel.anchor.col >= range.c1 && range.c1 > range.c0 ? range.c0 : range.c1,
  };
}

/** 从 from 往 dir 走 count 步（跳过隐藏行列；从合并区出发时从它的边上走）。 */
function walk(
  from: XlsxCellPos,
  dir: XlsxDir,
  count: number,
  ctx: XlsxSelectionContext,
): XlsxCellPos {
  const merge = ctx.mergeAt(from);
  if (dir === "up" || dir === "down") {
    const step = dir === "down" ? 1 : -1;
    const start = merge ? (step > 0 ? merge.r1 : merge.r0) : from.row;
    return { row: stepVisible(start, step, count, ctx.rowCount, ctx.hiddenRows), col: from.col };
  }
  const step = dir === "right" ? 1 : -1;
  const start = merge ? (step > 0 ? merge.c1 : merge.c0) : from.col;
  return { row: from.row, col: stepVisible(start, step, count, ctx.colCount, ctx.hiddenCols) };
}

function moveOrExtend(
  sel: XlsxSelection,
  target: XlsxCellPos,
  extend: boolean,
  ctx: XlsxSelectionContext,
): XlsxSelection {
  return extend ? extendTo(sel, target, ctx) : collapseTo(target, ctx);
}

function selectLines(
  sel: XlsxSelection,
  axis: "rows" | "cols",
  from: number,
  to: number,
  append: boolean | undefined,
  ctx: XlsxSelectionContext,
): XlsxSelection {
  const lo = Math.max(0, Math.min(from, to));
  const range: XlsxRange =
    axis === "rows"
      ? { r0: lo, r1: Math.min(ctx.rowCount - 1, Math.max(from, to)), c0: 0, c1: ctx.colCount - 1 }
      : { r0: 0, r1: ctx.rowCount - 1, c0: lo, c1: Math.min(ctx.colCount - 1, Math.max(from, to)) };
  const active =
    axis === "rows"
      ? { row: lo, col: firstVisible(ctx.colCount, ctx.hiddenCols) }
      : { row: firstVisible(ctx.rowCount, ctx.hiddenRows), col: lo };
  const ranges = append ? [...sel.ranges, range] : [range];
  return {
    ranges,
    activeRange: ranges.length - 1,
    active,
    anchor: active,
    mode: axis,
    object: null,
  };
}

export function reduceSelection(
  sel: XlsxSelection,
  action: XlsxSelectionAction,
  ctx: XlsxSelectionContext,
): XlsxSelection {
  switch (action.type) {
    case "set":
      return action.selection;
    case "selectObject":
      return { ...sel, object: { objectId: action.objectId } };
    case "click":
      return action.shift ? extendTo(sel, action.pos, ctx) : collapseTo(action.pos, ctx);
    case "drag":
      return extendTo(sel, action.pos, ctx);
    case "move": {
      const from = action.extend ? movingCorner(sel) : sel.active;
      const target = action.jump ? ctx.edge(from, action.dir) : walk(from, action.dir, 1, ctx);
      return target ? moveOrExtend(sel, target, action.extend, ctx) : sel;
    }
    case "page": {
      const from = action.extend ? movingCorner(sel) : sel.active;
      const vertical = action.dir === "up" || action.dir === "down";
      return moveOrExtend(
        sel,
        walk(from, action.dir, vertical ? ctx.pageRows : ctx.pageCols, ctx),
        action.extend,
        ctx,
      );
    }
    case "home": {
      const from = action.extend ? movingCorner(sel) : sel.active;
      const target = { row: from.row, col: firstVisible(ctx.colCount, ctx.hiddenCols) };
      return moveOrExtend(sel, target, action.extend, ctx);
    }
    case "end": {
      const from = action.extend ? movingCorner(sel) : sel.active;
      return moveOrExtend(sel, { row: from.row, col: ctx.colCount - 1 }, action.extend, ctx);
    }
    case "docStart": {
      const target = {
        row: firstVisible(ctx.rowCount, ctx.hiddenRows),
        col: firstVisible(ctx.colCount, ctx.hiddenCols),
      };
      return moveOrExtend(sel, target, action.extend, ctx);
    }
    case "docEnd":
      return moveOrExtend(
        sel,
        { row: ctx.rowCount - 1, col: ctx.colCount - 1 },
        action.extend,
        ctx,
      );
    case "selectRows":
      return selectLines(sel, "rows", action.from, action.to, action.append, ctx);
    case "selectCols":
      return selectLines(sel, "cols", action.from, action.to, action.append, ctx);
    case "selectAll": {
      const range = { r0: 0, r1: ctx.rowCount - 1, c0: 0, c1: ctx.colCount - 1 };
      return { ...sel, ranges: [range], activeRange: 0, mode: "all", object: null };
    }
    default:
      return sel;
  }
}
