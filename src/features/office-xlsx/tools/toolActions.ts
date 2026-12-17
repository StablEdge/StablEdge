/**
 * 把菜单 / 工具栏动作落成「要做的事」（纯函数）：要么是一批 op，要么交给宿主（剪贴板、浮层、对话框）。
 * 真正发送和弹 UI 在 useXlsxTools 里做。
 */
import type { OfficeOp, XlsxRange } from "../../../generated/commands";
import { rangeValuesOp } from "../data/editOps";
import type { XlsxCellPos, XlsxSelection } from "../interaction/selectionTypes";
import { currentRegion } from "./dataRegion";
import { colPxToChars, rowPxToPt } from "./sizeUnits";
import { rangesCellCount } from "./toolbarModel";
import {
  colSpanOf,
  colWidthOp,
  copyStyleOp,
  deleteColsOp,
  deleteRowsOp,
  freezeOp,
  insertColsOp,
  insertRowsOp,
  rangeStyleOps,
  rowHeightOp,
  rowSpanOf,
  sortOp,
  type XlsxIndexSpan,
} from "./toolOps";
import type { XlsxAnnotateCommand, XlsxToolAction, XlsxToolAxis } from "./toolTypes";

export type XlsxCellKind = "empty" | "text" | "number" | "other";

export type XlsxToolNotice = { key: string; params?: Record<string, string | number> };

export type XlsxToolEffect =
  /** cells：样式类改动涉及的格数，超过 XLSX_TOOLS_CONFIRM_CELLS 先确认。 */
  | { kind: "ops"; ops: OfficeOp[]; notice?: XlsxToolNotice; cells?: number }
  | { kind: "clipboard"; command: "cut" | "copy" | "paste" | "pasteValues" }
  | { kind: "sizeEditor"; axis: XlsxToolAxis; span: XlsxIndexSpan }
  | { kind: "sortDialog"; range: XlsxRange; hasHeader: boolean }
  | { kind: "annotate"; command: XlsxAnnotateCommand }
  | { kind: "none" };

export type XlsxToolActionContext = {
  sheetId: string;
  selection: XlsxSelection;
  /** 本会话里复制 / 剪切过的区域（只粘贴格式的源）。 */
  copySource: { sheetId: string; range: XlsxRange } | null;
  /** 只看已加载的块；没加载的当空。 */
  cellKind(row: number, col: number): XlsxCellKind;
  rowCount: number;
  colCount: number;
};

export function activeRangeOf(selection: XlsxSelection): XlsxRange {
  const range = selection.ranges[selection.activeRange] ?? selection.ranges[0];
  const { row, col } = selection.active;
  return range ?? { r0: row, c0: col, r1: row, c1: col };
}

const isSingleCell = (r: XlsxRange) => r.r0 === r.r1 && r.c0 === r.c1;

/**
 * 首行像不像标题：首行非空格全是文字，且第二行在这些列里出现了非文字的值。
 * 和 Excel 快速排序的猜法同一思路，猜不准时用户可以在自定义排序里改。
 */
export function guessHasHeader(
  range: XlsxRange,
  cellKind: (row: number, col: number) => XlsxCellKind,
): boolean {
  if (range.r1 <= range.r0) return false;
  let textCols = 0;
  let typedBelow = false;
  for (let c = range.c0; c <= range.c1; c += 1) {
    const head = cellKind(range.r0, c);
    if (head === "empty") continue;
    if (head !== "text") return false;
    textCols += 1;
    const below = cellKind(range.r0 + 1, c);
    if (below === "number" || below === "other") typedBelow = true;
  }
  return textCols > 0 && typedBelow;
}

/** 排序范围：选了一片就用这片；只选一格时扩到连续数据区并提示。 */
export function sortRangeOf(ctx: XlsxToolActionContext): { range: XlsxRange; expanded: boolean } {
  const range = activeRangeOf(ctx.selection);
  if (!isSingleCell(range)) return { range, expanded: false };
  const region = currentRegion(
    { row: range.r0, col: range.c0 },
    (r, c) => ctx.cellKind(r, c) !== "empty",
    { rowCount: ctx.rowCount, colCount: ctx.colCount },
  );
  return { range: region, expanded: !isSingleCell(region) };
}

function clampCol(col: number, range: XlsxRange): number {
  return Math.min(range.c1, Math.max(range.c0, col));
}

/** 只粘贴格式：目标只选了一格时按源的大小铺开（同 Excel）。 */
export function pasteFormatsTarget(source: XlsxRange, target: XlsxRange): XlsxRange {
  if (!isSingleCell(target)) return target;
  return {
    r0: target.r0,
    c0: target.c0,
    r1: target.r0 + (source.r1 - source.r0),
    c1: target.c0 + (source.c1 - source.c0),
  };
}

/** 按区间去重（Ctrl 多选可能重复选同一块）。 */
function uniqueRanges(ranges: readonly XlsxRange[]): XlsxRange[] {
  const byKey = new Map<string, XlsxRange>();
  for (const r of ranges) byKey.set(`${r.r0},${r.c0},${r.r1},${r.c1}`, r);
  return [...byKey.values()];
}

function sortEffect(
  ctx: XlsxToolActionContext,
  descending: boolean,
  active: XlsxCellPos,
): XlsxToolEffect {
  const { range, expanded } = sortRangeOf(ctx);
  if (isSingleCell(range)) return { kind: "none" };
  const hasHeader = guessHasHeader(range, ctx.cellKind);
  const op = sortOp(
    ctx.sheetId,
    range,
    [{ col: clampCol(active.col, range), descending }],
    hasHeader,
  );
  return expanded
    ? {
        kind: "ops",
        ops: [op],
        notice: { key: "office.xlsxTools.notice.sortExpanded", params: { range: op.range } },
      }
    : { kind: "ops", ops: [op] };
}

export function resolveToolAction(
  action: XlsxToolAction,
  ctx: XlsxToolActionContext,
): XlsxToolEffect {
  const { sheetId, selection } = ctx;
  const ops = (...list: OfficeOp[]): XlsxToolEffect => ({ kind: "ops", ops: list });
  switch (action.type) {
    case "clipboard":
      return { kind: "clipboard", command: action.command };
    case "pasteFormats": {
      if (!ctx.copySource) return { kind: "none" };
      const target = pasteFormatsTarget(ctx.copySource.range, activeRangeOf(selection));
      return {
        kind: "ops",
        ops: [copyStyleOp(ctx.copySource, { sheetId, range: target })],
        cells: rangesCellCount([target]),
      };
    }
    case "style": {
      const ranges = uniqueRanges(selection.ranges);
      return {
        kind: "ops",
        ops: rangeStyleOps(sheetId, ranges, action.patch),
        cells: rangesCellCount(ranges),
      };
    }
    case "insert":
      return ops(
        action.axis === "row"
          ? insertRowsOp(sheetId, action.span)
          : insertColsOp(sheetId, action.span),
      );
    case "delete":
      return ops(
        action.axis === "row"
          ? deleteRowsOp(sheetId, action.span)
          : deleteColsOp(sheetId, action.span),
      );
    case "clearContents":
      // 每块一条，1×1 的空串填满整块：清值保留样式（批 2 的 xlsx_set_range_values 口径）。
      return ops(
        ...uniqueRanges(selection.ranges).map((range) => rangeValuesOp(sheetId, range, [[""]])),
      );
    case "sort":
      return sortEffect(ctx, action.descending, selection.active);
    case "customSort": {
      const { range } = sortRangeOf(ctx);
      return { kind: "sortDialog", range, hasHeader: guessHasHeader(range, ctx.cellKind) };
    }
    case "freeze":
      return ops(freezeOp(sheetId, action.choice, selection.active));
    case "sizeEditor":
      return { kind: "sizeEditor", axis: action.axis, span: action.span };
    case "annotate":
      return { kind: "annotate", command: action.command };
    case "hide":
    case "unhide": {
      const hidden = action.type === "hide";
      return ops(
        action.axis === "row"
          ? rowHeightOp(sheetId, action.span, { hidden })
          : colWidthOp(sheetId, action.span, { hidden }),
      );
    }
  }
}

/**
 * 拖动表头分界线松手（稿 5）：拖的是选中整行 / 整列里的一条时，选中的一起改；拖到 0 是隐藏。
 */
export function headerResizeOp(
  sheetId: string,
  selection: XlsxSelection,
  axis: XlsxToolAxis,
  index: number,
  sizePx: number,
): OfficeOp {
  const range = activeRangeOf(selection);
  const wholeMode = axis === "row" ? selection.mode === "rows" : selection.mode === "cols";
  const selected = axis === "row" ? rowSpanOf(range) : colSpanOf(range);
  const span =
    wholeMode && index >= selected.from && index <= selected.to
      ? selected
      : { from: index, to: index };
  if (sizePx <= 0) {
    return axis === "row"
      ? rowHeightOp(sheetId, span, { hidden: true })
      : colWidthOp(sheetId, span, { hidden: true });
  }
  return axis === "row"
    ? rowHeightOp(sheetId, span, { heightPt: rowPxToPt(sizePx) })
    : colWidthOp(sheetId, span, { widthChars: colPxToChars(sizePx) });
}

/** 行高 / 列宽浮层点确定：value 是字符数或磅，0 = 隐藏。 */
export function sizeEditorOp(
  sheetId: string,
  axis: XlsxToolAxis,
  span: XlsxIndexSpan,
  value: number,
): OfficeOp {
  if (value === 0) {
    return axis === "col"
      ? colWidthOp(sheetId, span, { hidden: true })
      : rowHeightOp(sheetId, span, { hidden: true });
  }
  return axis === "col"
    ? colWidthOp(sheetId, span, { widthChars: value, hidden: false })
    : rowHeightOp(sheetId, span, { heightPt: value, hidden: false });
}
