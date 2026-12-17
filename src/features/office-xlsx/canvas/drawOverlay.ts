/**
 * 叠加画布（设计 §3.5）：选区底色、活动块边框、活动格框、复制虚线框，最后按 order 画各批登记的装饰。
 * 选中了浮动对象时格子选区不显示（A.3）。
 */
import type { XlsxRange } from "../../../generated/commands";
import type { XlsxSelection } from "../interaction/selectionTypes";
import type {
  XlsxClipboardMark,
  XlsxOverlayDecoration,
  XlsxViewportHelpers,
} from "../ui/gridTypes";
import type { XlsxCanvasPalette } from "./canvasTheme";
import { rangeRects, type XlsxViewport } from "./viewport";

const MARQUEE_DASH = [4, 3];
const MARQUEE_WIDTH_PX = 2;
const HALF = 0.5;

function isSingleCell(range: XlsxRange, merge: XlsxRange | null): boolean {
  const target = merge ?? { r0: range.r0, r1: range.r0, c0: range.c0, c1: range.c0 };
  return (
    range.r0 === target.r0 &&
    range.r1 === target.r1 &&
    range.c0 === target.c0 &&
    range.c1 === target.c1
  );
}

function strokeRanges(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  range: XlsxRange,
  width: number,
): void {
  const inset = width / 2;
  for (const rect of rangeRects(view, range)) {
    ctx.strokeRect(
      Math.round(rect.x) + inset - HALF,
      Math.round(rect.y) + inset - HALF,
      Math.round(rect.w) - width + 1,
      Math.round(rect.h) - width + 1,
    );
  }
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  selection: XlsxSelection,
  clipboard: XlsxClipboardMark | null,
  sheetId: string,
  palette: XlsxCanvasPalette,
  decorations: XlsxOverlayDecoration[],
  helpers: XlsxViewportHelpers,
): void {
  ctx.clearRect(0, 0, view.width, view.height);
  if (!selection.object) {
    const g = view.geometry;
    const activeMerge = g.mergeAt(selection.active.row, selection.active.col);
    const activeCell = activeMerge ?? {
      r0: selection.active.row,
      r1: selection.active.row,
      c0: selection.active.col,
      c1: selection.active.col,
    };
    const activeRange = selection.ranges[selection.activeRange];
    const single =
      selection.ranges.length === 1 &&
      activeRange !== undefined &&
      isSingleCell(activeRange, activeMerge);
    if (!single) {
      ctx.fillStyle = palette.selectionFill;
      for (const range of selection.ranges) {
        for (const rect of rangeRects(view, range)) ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      }
      // 活动格本身不加底色（照 Excel）
      for (const rect of rangeRects(view, activeCell)) {
        ctx.clearRect(rect.x, rect.y, rect.w, rect.h);
      }
    }
    // 照 Excel：单块选区粗框框住整块；多块时只给活动格一个细框
    const multi = selection.ranges.length > 1;
    const width = multi ? 1 : palette.activeBorderPx;
    ctx.strokeStyle = palette.activeBorder;
    ctx.lineWidth = width;
    strokeRanges(ctx, view, multi || !activeRange ? activeCell : activeRange, width);
  }
  if (clipboard && clipboard.sheetId === sheetId) {
    ctx.save();
    ctx.strokeStyle = palette.marquee;
    ctx.lineWidth = MARQUEE_WIDTH_PX;
    ctx.setLineDash(MARQUEE_DASH);
    strokeRanges(ctx, view, clipboard.range, MARQUEE_WIDTH_PX);
    ctx.restore();
  }
  for (const decoration of [...decorations].sort((a, b) => a.order - b.order)) {
    ctx.save();
    decoration.draw(ctx, helpers);
    ctx.restore();
  }
}
