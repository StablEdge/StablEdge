/**
 * 表头画布（设计 §3.5）：列字母、行号、左上角块、冻结分隔线。选中的行列表头加底色，
 * 按几何判断（A.8「11-19 18:4x」④）：选区覆盖的行列都高亮，整行 / 整列选中时加深。
 */
import type { XlsxRange } from "../../../generated/commands";
import { columnLabel } from "../model/xlsxModel";
import type { XlsxCanvasPalette } from "./canvasTheme";
import type { XlsxViewport } from "./viewport";

/** 表头字号（CSS 像素，100% 缩放时）。 */
const HEADER_FONT_PX = 11;
const HALF = 0.5;
/** 冻结分隔线粗细（CSS 像素）。 */
const FREEZE_LINE_PX = 1;

/** 一段表头：冻结段或滚动段；offset / length 是它在容器里的位置和长度（画时裁在里面）。 */
type HeaderBand = { start: number; end: number; offset: number; length: number; origin: number };

function headerBands(view: XlsxViewport, axis: "row" | "col"): HeaderBand[] {
  const bands = new Map<number, HeaderBand>();
  for (const pane of view.panes) {
    const band: HeaderBand =
      axis === "col"
        ? {
            start: pane.cols.c0,
            end: pane.cols.c1,
            offset: pane.rect.x,
            length: pane.rect.w,
            origin: pane.originX,
          }
        : {
            start: pane.rows.r0,
            end: pane.rows.r1,
            offset: pane.rect.y,
            length: pane.rect.h,
            origin: pane.originY,
          };
    bands.set(band.offset, band);
  }
  return [...bands.values()];
}

function clipBand(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  axis: "row" | "col",
  band: HeaderBand,
): void {
  ctx.save();
  ctx.beginPath();
  if (axis === "col") ctx.rect(band.offset, 0, band.length, view.headerHeight);
  else ctx.rect(0, band.offset, view.headerWidth, band.length);
  ctx.clip();
}

function covers(ranges: XlsxRange[], axis: "row" | "col", index: number): boolean {
  return ranges.some((range) =>
    axis === "row"
      ? range.r0 <= index && index <= range.r1
      : range.c0 <= index && index <= range.c1,
  );
}

export function drawHeaders(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  ranges: XlsxRange[],
  palette: XlsxCanvasPalette,
): void {
  const g = view.geometry;
  const { zoom, headerWidth, headerHeight } = view;
  ctx.clearRect(0, 0, view.width, view.height);
  ctx.fillStyle = palette.headerBackground;
  ctx.fillRect(0, 0, view.width, headerHeight);
  ctx.fillRect(0, 0, headerWidth, view.height);
  ctx.font = `${(HEADER_FONT_PX * zoom).toFixed(2)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 1;

  for (const band of headerBands(view, "col")) {
    clipBand(ctx, view, "col", band);
    for (let c = band.start; c <= band.end; c += 1) {
      const w = g.colWidth(c) * zoom;
      if (w <= 0) continue;
      const x = band.offset + (g.colLeft(c) - band.origin) * zoom;
      if (x + w < headerWidth) continue;
      const selected = covers(ranges, "col", c);
      if (selected) {
        ctx.fillStyle = palette.headerSelectedBackground;
        ctx.fillRect(x, 0, w, headerHeight);
      }
      ctx.fillStyle = selected ? palette.headerSelectedText : palette.headerText;
      ctx.fillText(columnLabel(c), x + w / 2, headerHeight / 2);
      ctx.strokeStyle = palette.headerGridline;
      ctx.beginPath();
      ctx.moveTo(Math.round(x + w) - HALF, 0);
      ctx.lineTo(Math.round(x + w) - HALF, headerHeight);
      ctx.stroke();
    }
    ctx.restore();
  }
  for (const band of headerBands(view, "row")) {
    clipBand(ctx, view, "row", band);
    for (let r = band.start; r <= band.end; r += 1) {
      const h = g.rowHeight(r) * zoom;
      if (h <= 0) continue;
      const y = band.offset + (g.rowTop(r) - band.origin) * zoom;
      if (y + h < headerHeight) continue;
      const selected = covers(ranges, "row", r);
      if (selected) {
        ctx.fillStyle = palette.headerSelectedBackground;
        ctx.fillRect(0, y, headerWidth, h);
      }
      ctx.fillStyle = selected ? palette.headerSelectedText : palette.headerText;
      ctx.fillText(String(r + 1), headerWidth / 2, y + h / 2);
      ctx.strokeStyle = palette.headerGridline;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y + h) - HALF);
      ctx.lineTo(headerWidth, Math.round(y + h) - HALF);
      ctx.stroke();
    }
    ctx.restore();
  }
  // 左上角块盖住两条表头的交叉处，表头和格子之间各一条分隔线
  ctx.fillStyle = palette.headerBackground;
  ctx.fillRect(0, 0, headerWidth, headerHeight);
  ctx.strokeStyle = palette.headerGridline;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(headerHeight) - HALF);
  ctx.lineTo(view.width, Math.round(headerHeight) - HALF);
  ctx.moveTo(Math.round(headerWidth) - HALF, 0);
  ctx.lineTo(Math.round(headerWidth) - HALF, view.height);
  ctx.stroke();
  drawFreezeLines(ctx, view, palette);
}

/** 冻结线画在表头画布上（最上层），穿过表头和格子区。 */
function drawFreezeLines(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  palette: XlsxCanvasPalette,
): void {
  ctx.strokeStyle = palette.headerText;
  ctx.lineWidth = FREEZE_LINE_PX;
  ctx.beginPath();
  if (view.frozenHeight > 0) {
    const y = Math.round(view.headerHeight + view.frozenHeight) - HALF;
    ctx.moveTo(0, y);
    ctx.lineTo(view.width, y);
  }
  if (view.frozenWidth > 0) {
    const x = Math.round(view.headerWidth + view.frozenWidth) - HALF;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, view.height);
  }
  ctx.stroke();
}
