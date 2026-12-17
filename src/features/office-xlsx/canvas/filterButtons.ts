/**
 * autoFilter 筛选按钮（设计 §3.5 内容层、A.5 onFilterButton）：画在筛选区表头行每列格子的右下角，
 * 照 Excel 的小方块加下三角。按钮位置只由几何决定，绘制和命中共用 filterButtonRect。
 */
import type { XlsxAutoFilter } from "../../../generated/commands";
import type { XlsxRect } from "../ui/gridTypes";
import type { XlsxCanvasPalette } from "./canvasTheme";
import { paneFor, toPaneRect, type XlsxPaneView, type XlsxViewport } from "./viewport";

/** 100% 缩放时按钮边长与离格边的空隙（CSS 像素）。 */
const BUTTON_PX = 15;
const INSET_PX = 1;
/** 格子比这还窄 / 矮就不画按钮（避免挤成一团）。 */
const MIN_CELL_PX = 6;
/** 三角宽占按钮边长的比例。 */
const ARROW_RATIO = 0.45;
const HALF = 0.5;

function autoFilterOf(view: XlsxViewport): XlsxAutoFilter | null {
  return view.geometry.layout.autoFilter ?? null;
}

/** (row, col) 是不是筛选区表头行上的格。 */
export function isFilterHeaderCell(view: XlsxViewport, row: number, col: number): boolean {
  const af = autoFilterOf(view);
  return !!af && row === af.startRow && col >= af.startCol && col <= af.endCol;
}

/** 按钮在容器里的矩形（不裁剪）；格子被隐藏或太小时返回 null。 */
function buttonInPane(view: XlsxViewport, pane: XlsxPaneView, row: number, col: number) {
  const cell = toPaneRect(view, pane, { r0: row, c0: col, r1: row, c1: col });
  if (cell.w < MIN_CELL_PX || cell.h < MIN_CELL_PX) return null;
  const size = Math.min(BUTTON_PX * view.zoom, cell.w - INSET_PX * 2, cell.h - INSET_PX * 2);
  const inset = INSET_PX * view.zoom;
  return { x: cell.x + cell.w - size - inset, y: cell.y + cell.h - size - inset, w: size, h: size };
}

function inside(rect: XlsxRect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
}

/** 按钮矩形（容器 CSS 像素）；不是筛选表头格、不可见或太小返回 null。 */
export function filterButtonRect(view: XlsxViewport, row: number, col: number): XlsxRect | null {
  if (!isFilterHeaderCell(view, row, col)) return null;
  const pane = paneFor(view, row, col);
  return pane ? buttonInPane(view, pane, row, col) : null;
}

/** 容器坐标落在 (row, col) 的筛选按钮上时返回按钮矩形。 */
export function hitFilterButton(
  view: XlsxViewport,
  row: number,
  col: number,
  x: number,
  y: number,
): XlsxRect | null {
  const rect = filterButtonRect(view, row, col);
  return rect && inside(rect, x, y) ? rect : null;
}

function drawButton(ctx: CanvasRenderingContext2D, rect: XlsxRect, palette: XlsxCanvasPalette) {
  ctx.fillStyle = palette.headerBackground;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.strokeStyle = palette.headerGridline;
  ctx.lineWidth = 1;
  ctx.strokeRect(rect.x + HALF, rect.y + HALF, rect.w - 1, rect.h - 1);
  const aw = rect.w * ARROW_RATIO;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  ctx.fillStyle = palette.headerText;
  ctx.beginPath();
  ctx.moveTo(cx - aw / 2, cy - aw / 4);
  ctx.lineTo(cx + aw / 2, cy - aw / 4);
  ctx.lineTo(cx, cy + aw / 4);
  ctx.closePath();
  ctx.fill();
}

/** 在内容层上画可见窗格里的所有筛选按钮；每个窗格单独裁剪，冻结区不会互相盖。 */
export function drawFilterButtons(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  palette: XlsxCanvasPalette,
): void {
  const af = autoFilterOf(view);
  if (!af) return;
  const row = af.startRow;
  for (const pane of view.panes) {
    if (row < pane.rows.r0 || row > pane.rows.r1) continue;
    const c0 = Math.max(af.startCol, pane.cols.c0);
    const c1 = Math.min(af.endCol, pane.cols.c1);
    if (c1 < c0 || paneFor(view, row, c0) !== pane) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(pane.rect.x, pane.rect.y, pane.rect.w, pane.rect.h);
    ctx.clip();
    for (let col = c0; col <= c1; col += 1) {
      const rect = buttonInPane(view, pane, row, col);
      if (rect) drawButton(ctx, rect, palette);
    }
    ctx.restore();
  }
}
