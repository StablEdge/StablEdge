/**
 * 内容画布（设计 §3.5）：每个窗格依次画 底色 → 网格线 → 格子填充 → 合并区 → 边框 → underlay（条件格式数据条，paintCf）→ 文字。
 * 坐标是容器 CSS 像素，调用方已按 devicePixelRatio setTransform。块没到的格不画（留白，不当成空格写回）。
 */
import type {
  XlsxBlockCell,
  XlsxCellBorderSide,
  XlsxCellStyle,
  XlsxDefaultFont,
  XlsxRange,
} from "../../../generated/commands";
import { BLOCK_PENDING, type XlsxCellRead } from "../data/blockCacheTypes";
import type { XlsxCanvasPalette } from "./canvasTheme";
import {
  XLSX_CELL_PADDING_X,
  XLSX_LINE_HEIGHT_RATIO,
  fitNumber,
  fontPx,
  fontString,
  horizontalAlign,
  isNumericCell,
  measure,
  verticalAlign,
  wrapLines,
} from "./cellText";
import { toPaneRect, type XlsxPaneView, type XlsxViewport } from "./viewport";

export type XlsxDrawSource = {
  cell(row: number, col: number): XlsxCellRead;
  style(styleId: number): XlsxCellStyle;
  defaultFont: XlsxDefaultFont;
  showGridLines: boolean;
  underlay?: (ctx: CanvasRenderingContext2D, view: XlsxViewport, pane: XlsxPaneView) => void;
};

/** 线宽（CSS 像素，不随缩放变，照 Excel）。没列的（thin、hair、细虚线）都是 1（strokeSide 兜底）。 */
const BORDER_WIDTH: Record<string, number> = {
  medium: 2,
  mediumDashed: 2,
  mediumDashDot: 2,
  mediumDashDotDot: 2,
  slantDashDot: 2,
  thick: 3,
  double: 3,
};
const BORDER_DASH: Record<string, number[]> = {
  dashed: [3, 1],
  dotted: [1, 1],
  hair: [1, 1],
  dashDot: [3, 1, 1, 1],
  dashDotDot: [3, 1, 1, 1, 1, 1],
  mediumDashed: [6, 2],
  mediumDashDot: [6, 2, 2, 2],
  mediumDashDotDot: [6, 2, 2, 2, 2, 2],
  slantDashDot: [6, 2, 2, 2],
};
const HALF = 0.5;
/** 下划线 / 删除线相对文字中线的偏移（字号的倍数）。 */
const UNDERLINE_OFFSET_RATIO = 0.36;
const STRIKE_OFFSET_RATIO = 0.04;

function readCell(src: XlsxDrawSource, row: number, col: number): XlsxBlockCell | null {
  const read = src.cell(row, col);
  return read === BLOCK_PENDING ? null : read;
}

/** 窗格里的合并区（含跨进窗格的部分）。 */
function mergesIn(view: XlsxViewport, pane: XlsxPaneView): XlsxRange[] {
  return view.geometry.mergesIn({
    r0: pane.rows.r0,
    r1: pane.rows.r1,
    c0: pane.cols.c0,
    c1: pane.cols.c1,
  });
}

function drawFills(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  pane: XlsxPaneView,
  src: XlsxDrawSource,
  palette: XlsxCanvasPalette,
): void {
  if (!palette.drawCellFills) return;
  const g = view.geometry;
  for (let r = pane.rows.r0; r <= pane.rows.r1; r += 1) {
    if (g.isRowHidden(r)) continue;
    for (let c = pane.cols.c0; c <= pane.cols.c1; c += 1) {
      const cell = readCell(src, r, c);
      const fill = cell ? src.style(cell.s).backgroundColor : null;
      if (!fill || g.mergeAt(r, c)) continue;
      const rect = toPaneRect(view, pane, { r0: r, r1: r, c0: c, c1: c });
      ctx.fillStyle = fill;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
  }
}

function drawGridLines(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  pane: XlsxPaneView,
  palette: XlsxCanvasPalette,
): void {
  const g = view.geometry;
  const { rect } = pane;
  ctx.strokeStyle = palette.gridline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let c = pane.cols.c0; c <= pane.cols.c1; c += 1) {
    if (g.isColHidden(c)) continue;
    const x = Math.round(rect.x + (g.colLeft(c + 1) - pane.originX) * view.zoom) - HALF;
    ctx.moveTo(x, rect.y);
    ctx.lineTo(x, rect.y + rect.h);
  }
  for (let r = pane.rows.r0; r <= pane.rows.r1; r += 1) {
    if (g.isRowHidden(r)) continue;
    const y = Math.round(rect.y + (g.rowTop(r + 1) - pane.originY) * view.zoom) - HALF;
    ctx.moveTo(rect.x, y);
    ctx.lineTo(rect.x + rect.w, y);
  }
  ctx.stroke();
}

/** 合并区内部盖一层底色（或左上格的填充），网格线只留外框。 */
function drawMerges(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  pane: XlsxPaneView,
  src: XlsxDrawSource,
  palette: XlsxCanvasPalette,
): void {
  for (const merge of mergesIn(view, pane)) {
    const rect = toPaneRect(view, pane, merge);
    const cell = readCell(src, merge.r0, merge.c0);
    const fill = palette.drawCellFills && cell ? src.style(cell.s).backgroundColor : null;
    ctx.fillStyle = fill ?? palette.background;
    ctx.fillRect(rect.x, rect.y, rect.w - 1, rect.h - 1);
  }
}

function strokeSide(
  ctx: CanvasRenderingContext2D,
  side: XlsxCellBorderSide | null,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  palette: XlsxCanvasPalette,
): void {
  if (!side || side.style === "none") return;
  const width = BORDER_WIDTH[side.style] ?? 1;
  ctx.strokeStyle = side.color ?? palette.text;
  ctx.lineWidth = width;
  ctx.setLineDash(BORDER_DASH[side.style] ?? []);
  const offset = width % 2 ? HALF : 0;
  ctx.beginPath();
  ctx.moveTo(Math.round(x0) - offset, Math.round(y0) - offset);
  ctx.lineTo(Math.round(x1) - offset, Math.round(y1) - offset);
  ctx.stroke();
}

function drawBorders(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  pane: XlsxPaneView,
  src: XlsxDrawSource,
  palette: XlsxCanvasPalette,
): void {
  const g = view.geometry;
  for (let r = pane.rows.r0; r <= pane.rows.r1; r += 1) {
    if (g.isRowHidden(r)) continue;
    for (let c = pane.cols.c0; c <= pane.cols.c1; c += 1) {
      const cell = readCell(src, r, c);
      const border = cell ? src.style(cell.s).border : null;
      if (!border) continue;
      const rect = toPaneRect(view, pane, g.mergeAt(r, c) ?? { r0: r, r1: r, c0: c, c1: c });
      const right = rect.x + rect.w;
      const bottom = rect.y + rect.h;
      strokeSide(ctx, border.top, rect.x, rect.y, right, rect.y, palette);
      strokeSide(ctx, border.bottom, rect.x, bottom, right, bottom, palette);
      strokeSide(ctx, border.left, rect.x, rect.y, rect.x, bottom, palette);
      strokeSide(ctx, border.right, right, rect.y, right, bottom, palette);
    }
  }
  ctx.setLineDash([]);
}

/** 靠左的文字右边是空格（已到达、确实没内容）时往右溢出，照 Excel；返回可用的右边界。 */
function overflowRight(
  view: XlsxViewport,
  pane: XlsxPaneView,
  src: XlsxDrawSource,
  row: number,
  col: number,
  need: number,
  from: number,
): number {
  const g = view.geometry;
  let right = from;
  for (let c = col + 1; c <= pane.cols.c1 && right < need; c += 1) {
    const next = src.cell(row, c);
    // 块还没到、有内容、合并区都挡住溢出；只有格式没有值的格不挡（照 Excel）
    if (next === BLOCK_PENDING || (next !== null && next.v !== "") || g.mergeAt(row, c)) break;
    right += g.colWidth(c) * view.zoom;
  }
  return right;
}

function drawText(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  pane: XlsxPaneView,
  src: XlsxDrawSource,
  palette: XlsxCanvasPalette,
): void {
  const g = view.geometry;
  const pad = XLSX_CELL_PADDING_X * view.zoom;
  for (let r = pane.rows.r0; r <= pane.rows.r1; r += 1) {
    if (g.isRowHidden(r)) continue;
    for (let c = pane.cols.c0; c <= pane.cols.c1; c += 1) {
      const merge = g.mergeAt(r, c);
      // 合并区在每个窗格里只画一次：轮到它在本窗格里第一个可见的格时画
      if (
        merge &&
        (r !== Math.max(merge.r0, pane.rows.r0) || c !== Math.max(merge.c0, pane.cols.c0))
      )
        continue;
      const at = merge ?? { r0: r, r1: r, c0: c, c1: c };
      const cell = readCell(src, at.r0, at.c0);
      if (!cell || cell.v === "" || g.isColHidden(c)) continue;
      const style = src.style(cell.s);
      const rect = toPaneRect(view, pane, at);
      ctx.font = fontString(style, src.defaultFont, view.zoom);
      const size = fontPx(style, src.defaultFont, view.zoom);
      const inner = Math.max(0, rect.w - pad * 2);
      const align = horizontalAlign(cell, style);
      const lines = style.wrapText
        ? wrapLines(ctx, cell.v, inner)
        : [isNumericCell(cell) ? fitNumber(ctx, cell.v, inner) : cell.v.replace(/\r?\n/g, " ")];
      const lineHeight = size * XLSX_LINE_HEIGHT_RATIO;
      const block = lineHeight * lines.length;
      const valign = verticalAlign(style);
      let y =
        valign === "top"
          ? rect.y
          : valign === "middle"
            ? rect.y + (rect.h - block) / 2
            : rect.y + rect.h - block;
      let clipRight = rect.x + rect.w;
      if (!merge && !style.wrapText && align === "left") {
        clipRight = overflowRight(
          view,
          pane,
          src,
          r,
          c,
          rect.x + pad + measure(ctx, lines[0]),
          clipRight,
        );
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, clipRight - rect.x, rect.h);
      ctx.clip();
      ctx.fillStyle = style.color ?? palette.text;
      ctx.textBaseline = "middle";
      for (const line of lines) {
        const width = measure(ctx, line);
        const x =
          align === "left"
            ? rect.x + pad
            : align === "right"
              ? rect.x + rect.w - pad - width
              : rect.x + (rect.w - width) / 2;
        const mid = y + lineHeight / 2;
        ctx.fillText(line, x, mid);
        const thickness = Math.max(1, view.zoom);
        if (style.underline) ctx.fillRect(x, mid + size * UNDERLINE_OFFSET_RATIO, width, thickness);
        if (style.strike) ctx.fillRect(x, mid + size * STRIKE_OFFSET_RATIO, width, thickness);
        y += lineHeight;
      }
      ctx.restore();
    }
  }
}

/** 画全部窗格。 */
export function drawCells(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  src: XlsxDrawSource,
  palette: XlsxCanvasPalette,
): void {
  ctx.clearRect(0, 0, view.width, view.height);
  for (const pane of view.panes) {
    const { rect } = pane;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    ctx.fillStyle = palette.background;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    // 有填充色的格盖掉网格线（照 Excel）
    if (src.showGridLines) drawGridLines(ctx, view, pane, palette);
    drawFills(ctx, view, pane, src, palette);
    drawMerges(ctx, view, pane, src, palette);
    drawBorders(ctx, view, pane, src, palette);
    src.underlay?.(ctx, view, pane);
    drawText(ctx, view, pane, src, palette);
    ctx.restore();
  }
}
