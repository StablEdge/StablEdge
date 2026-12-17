/**
 * 视口几何（设计 §3.3）：把「表格逻辑像素 + 滚动 + 缩放 + 冻结」换成四个窗格在容器里的位置。
 * 容器坐标是网格根元素内的 CSS 像素；表头随缩放一起放大（照 Excel）。
 *
 *   ┌corner┬──── 列表头 ────────┐
 *   │ 行   │ topLeft │ top      │   topLeft / top 只显示冻结行；topLeft / left 只显示冻结列
 *   │ 表头 │ left    │ main     │   main 随两个方向滚动，top 只横滚，left 只竖滚
 *   └──────┴─────────┴──────────┘
 */
import type { XlsxRange } from "../../../generated/commands";
import { XLSX_COL_HEADER_HEIGHT_PX, type XlsxSheetGeometry } from "../data/sheetLayout";
import type { XlsxPane, XlsxPaneRect, XlsxRect } from "../ui/gridPane";

export type XlsxPaneView = {
  pane: XlsxPane;
  /** 窗格在容器里的矩形（CSS 像素）。 */
  rect: XlsxRect;
  /** 窗格左上角对应的表格逻辑坐标。 */
  originX: number;
  originY: number;
  /** 窗格里能看到的行列（含部分露出的），闭区间；没有时 r1 < r0。 */
  rows: { r0: number; r1: number };
  cols: { c0: number; c1: number };
};

export type XlsxViewport = {
  zoom: number;
  width: number;
  height: number;
  headerWidth: number;
  headerHeight: number;
  /** 冻结区宽高（CSS 像素）。 */
  frozenWidth: number;
  frozenHeight: number;
  /** 滚动段左上角对应的表格逻辑坐标。 */
  scrollX: number;
  scrollY: number;
  panes: XlsxPaneView[];
  geometry: XlsxSheetGeometry;
};

/** 滚动位置是可滚动部分的 CSS 像素（scrollLeft / scrollTop）。 */
export function computeViewport(
  geometry: XlsxSheetGeometry,
  size: { width: number; height: number },
  scroll: { left: number; top: number },
  zoom: number,
): XlsxViewport {
  const headerWidth = geometry.rowHeaderWidth * zoom;
  const headerHeight = XLSX_COL_HEADER_HEIGHT_PX * zoom;
  const frozenWidth = Math.min(geometry.frozenWidth * zoom, Math.max(0, size.width - headerWidth));
  const frozenHeight = Math.min(
    geometry.frozenHeight * zoom,
    Math.max(0, size.height - headerHeight),
  );
  const scrollX = geometry.frozenWidth + scroll.left / zoom;
  const scrollY = geometry.frozenHeight + scroll.top / zoom;
  const xs = [
    { x: headerWidth, w: frozenWidth, origin: 0, frozen: true },
    {
      x: headerWidth + frozenWidth,
      w: Math.max(0, size.width - headerWidth - frozenWidth),
      origin: scrollX,
      frozen: false,
    },
  ];
  const ys = [
    { y: headerHeight, h: frozenHeight, origin: 0, frozen: true },
    {
      y: headerHeight + frozenHeight,
      h: Math.max(0, size.height - headerHeight - frozenHeight),
      origin: scrollY,
      frozen: false,
    },
  ];
  const names: XlsxPane[][] = [
    ["topLeft", "top"],
    ["left", "main"],
  ];
  const panes: XlsxPaneView[] = [];
  ys.forEach((yPart, yi) =>
    xs.forEach((xPart, xi) => {
      if (xPart.w <= 0 || yPart.h <= 0) return;
      const rowLimit = yPart.frozen ? geometry.frozenRows - 1 : geometry.rowCount - 1;
      const colLimit = xPart.frozen ? geometry.frozenCols - 1 : geometry.colCount - 1;
      panes.push({
        pane: names[yi][xi],
        rect: { x: xPart.x, y: yPart.y, w: xPart.w, h: yPart.h },
        originX: xPart.origin,
        originY: yPart.origin,
        rows: {
          r0: yPart.frozen ? 0 : geometry.rowAt(yPart.origin),
          r1: Math.min(rowLimit, geometry.rowAt(yPart.origin + yPart.h / zoom)),
        },
        cols: {
          c0: xPart.frozen ? 0 : geometry.colAt(xPart.origin),
          c1: Math.min(colLimit, geometry.colAt(xPart.origin + xPart.w / zoom)),
        },
      });
    }),
  );
  return {
    zoom,
    width: size.width,
    height: size.height,
    headerWidth,
    headerHeight,
    frozenWidth,
    frozenHeight,
    scrollX,
    scrollY,
    panes,
    geometry,
  };
}

/** 行（列）属于哪个窗格：冻结行在上面两格，其余在下面两格。 */
export function paneFor(view: XlsxViewport, row: number, col: number): XlsxPaneView | undefined {
  const top = row < view.geometry.frozenRows;
  const left = col < view.geometry.frozenCols;
  const name: XlsxPane = top ? (left ? "topLeft" : "top") : left ? "left" : "main";
  return view.panes.find((pane) => pane.pane === name);
}

/** 逻辑矩形 → 窗格里的容器矩形（不裁剪）。 */
export function toPaneRect(view: XlsxViewport, pane: XlsxPaneView, range: XlsxRange): XlsxRect {
  const g = view.geometry;
  const x = pane.rect.x + (g.colLeft(range.c0) - pane.originX) * view.zoom;
  const y = pane.rect.y + (g.rowTop(range.r0) - pane.originY) * view.zoom;
  return {
    x,
    y,
    w: (g.colLeft(range.c1 + 1) - g.colLeft(range.c0)) * view.zoom,
    h: (g.rowTop(range.r1 + 1) - g.rowTop(range.r0)) * view.zoom,
  };
}

function clip(rect: XlsxRect, bounds: XlsxRect): XlsxRect | null {
  const x0 = Math.max(rect.x, bounds.x);
  const y0 = Math.max(rect.y, bounds.y);
  const x1 = Math.min(rect.x + rect.w, bounds.x + bounds.w);
  const y1 = Math.min(rect.y + rect.h, bounds.y + bounds.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** range 分到各窗格后裁好的矩形（选区、装饰用）。 */
export function rangeRects(view: XlsxViewport, range: XlsxRange): XlsxPaneRect[] {
  const g = view.geometry;
  const out: XlsxPaneRect[] = [];
  for (const pane of view.panes) {
    const frozenRow = pane.pane === "topLeft" || pane.pane === "top";
    const frozenCol = pane.pane === "topLeft" || pane.pane === "left";
    const part = {
      r0: frozenRow ? range.r0 : Math.max(range.r0, g.frozenRows),
      r1: frozenRow ? Math.min(range.r1, g.frozenRows - 1) : range.r1,
      c0: frozenCol ? range.c0 : Math.max(range.c0, g.frozenCols),
      c1: frozenCol ? Math.min(range.c1, g.frozenCols - 1) : range.c1,
    };
    if (part.r1 < part.r0 || part.c1 < part.c0) continue;
    const rect = clip(toPaneRect(view, pane, part), pane.rect);
    if (rect) out.push({ ...rect, pane: pane.pane });
  }
  return out;
}

/** 合并区按左上格所在窗格算整块；被冻结区遮住或滚出去返回 null。 */
export function cellPaneRect(view: XlsxViewport, range: XlsxRange): XlsxPaneRect | null {
  const pane = paneFor(view, range.r0, range.c0);
  if (!pane) return null;
  const rect = toPaneRect(view, pane, range);
  return clip(rect, pane.rect) ? { ...rect, pane: pane.pane } : null;
}

/** 所有窗格可见区的并（取块用）。 */
export function visibleRange(view: XlsxViewport): XlsxRange | null {
  const main = view.panes.find((pane) => pane.pane === "main") ?? view.panes[view.panes.length - 1];
  if (!main) return null;
  return {
    r0: main.rows.r0,
    r1: Math.max(main.rows.r0, main.rows.r1),
    c0: main.cols.c0,
    c1: Math.max(main.cols.c0, main.cols.c1),
  };
}

export type XlsxHitPoint =
  | { area: "corner" }
  | { area: "colHeader"; col: number; pane: XlsxPane }
  | { area: "rowHeader"; row: number; pane: XlsxPane }
  | { area: "cell"; row: number; col: number; pane: XlsxPane };

/**
 * 容器坐标 → 命中的格 / 表头；落在视口外（滚动条区域）返回 null。
 * 先按 x、y 各自判断落在冻结段还是滚动段，再换算行列；表头按它对着的那一段算。
 */
export function hitTest(view: XlsxViewport, x: number, y: number): XlsxHitPoint | null {
  const g = view.geometry;
  if (x < 0 || y < 0 || x >= view.width || y >= view.height) return null;
  if (x < view.headerWidth && y < view.headerHeight) return { area: "corner" };
  const frozenX = x < view.headerWidth + view.frozenWidth;
  const frozenY = y < view.headerHeight + view.frozenHeight;
  const colX = frozenX
    ? (Math.max(x, view.headerWidth) - view.headerWidth) / view.zoom
    : view.scrollX + (x - view.headerWidth - view.frozenWidth) / view.zoom;
  const rowY = frozenY
    ? (Math.max(y, view.headerHeight) - view.headerHeight) / view.zoom
    : view.scrollY + (y - view.headerHeight - view.frozenHeight) / view.zoom;
  const pane: XlsxPane = frozenY ? (frozenX ? "topLeft" : "top") : frozenX ? "left" : "main";
  const col = g.colAt(colX);
  const row = g.rowAt(rowY);
  if (y < view.headerHeight) return { area: "colHeader", col, pane };
  if (x < view.headerWidth) return { area: "rowHeader", row, pane };
  return { area: "cell", row, col, pane };
}
