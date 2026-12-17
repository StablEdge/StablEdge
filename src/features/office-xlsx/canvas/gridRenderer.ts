/**
 * 网格的绘制循环（设计 §3.4 / §3.5）：一帧 = 读滚动位置 → 算视口 → 按可见区和滚动方向取块 → 画三张画布
 * → 通知 onFrame。所有重画都经 schedule() 合并到同一个 requestAnimationFrame。
 * 滚动用原生滚动条：scroller 里放一个和整表一样大的占位块，画布叠在上面、不收指针事件。
 */
import type { XlsxRange } from "../../../generated/commands";
import type { XlsxBlockCache, XlsxCellRead, XlsxScrollDir } from "../data/blockCacheTypes";
import { cfLookup } from "../data/blockCf";
import { XLSX_BLOCK_COLS, XLSX_BLOCK_ROWS } from "../data/blockKeys";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import { XLSX_COL_HEADER_HEIGHT_PX, type XlsxSheetGeometry } from "../data/sheetLayout";
import type { XlsxSelection } from "../interaction/selectionTypes";
import type {
  XlsxCellSource,
  XlsxClipboardMark,
  XlsxOverlayDecoration,
  XlsxViewportHelpers,
} from "../ui/gridTypes";
import { readCanvasPalette } from "./canvasTheme";
import { drawCells } from "./drawCells";
import { drawFilterButtons } from "./filterButtons";
import { drawHeaders } from "./drawHeaders";
import { drawOverlay } from "./drawOverlay";
import { withCf } from "./paintCf";
import { computeViewport, rangeRects, visibleRange, type XlsxViewport } from "./viewport";

export type XlsxRendererInputs = {
  session: XlsxSessionHandle;
  sheetId: string;
  selection(): XlsxSelection;
  clipboard(): XlsxClipboardMark | null;
  decorations(): XlsxOverlayDecoration[];
  cellSource(): XlsxCellSource | undefined;
  zoom(): number;
  showGridLines(): boolean;
  /** 有人接 onFilterButton 时才画筛选按钮（点了没反应的按钮不画）。 */
  filterButtons(): boolean;
};

export type XlsxCanvasSet = {
  content: HTMLCanvasElement;
  overlay: HTMLCanvasElement;
  headers: HTMLCanvasElement;
};

function scrollDir(
  prev: { left: number; top: number },
  next: { left: number; top: number },
): XlsxScrollDir {
  const dx = next.left - prev.left;
  const dy = next.top - prev.top;
  if (dx === 0 && dy === 0) return "none";
  if (Math.abs(dy) >= Math.abs(dx)) return dy > 0 ? "down" : "up";
  return dx > 0 ? "right" : "left";
}

function prepare(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  dpr: number,
): CanvasRenderingContext2D | null {
  const w = Math.max(1, Math.round(width * dpr));
  const h = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }
  const ctx = canvas.getContext("2d");
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/** 线上下一块的起点。 */
function nextBlockStart(index: number, size: number): number {
  return (Math.floor(index / size) + 1) * size;
}

/**
 * 冻结窗格不在 ensure 的可见区里（滚远了会和主窗格隔开很多块），每块碰一下 cell()，
 * 缺的块按正常队列补取。
 */
function touchBlocks(
  cache: XlsxBlockCache,
  sheetId: string,
  rows: { r0: number; r1: number },
  cols: { c0: number; c1: number },
): void {
  for (let r = rows.r0; r <= rows.r1; r = nextBlockStart(r, XLSX_BLOCK_ROWS)) {
    for (let c = cols.c0; c <= cols.c1; c = nextBlockStart(c, XLSX_BLOCK_COLS)) {
      cache.cell(sheetId, r, c);
    }
  }
}

export class XlsxGridRenderer {
  geometry: XlsxSheetGeometry | null = null;
  view: XlsxViewport | null = null;
  private scroller: HTMLDivElement | null = null;
  private canvases: XlsxCanvasSet | null = null;
  private frameListeners = new Set<() => void>();
  private raf = 0;
  /** scrollTo 的目标（逻辑像素），下一帧先套上再画。 */
  private pendingScroll: { left: number; top: number } | null = null;
  private lastScroll = { left: 0, top: 0 };

  constructor(private readonly inputs: XlsxRendererInputs) {}

  attach(scroller: HTMLDivElement, canvases: XlsxCanvasSet): void {
    this.scroller = scroller;
    this.canvases = canvases;
    this.schedule();
  }

  detach(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.scroller = null;
    this.canvases = null;
  }

  setGeometry(geometry: XlsxSheetGeometry | null): void {
    this.geometry = geometry;
    this.schedule();
  }

  onFrame(listener: () => void): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  /** 逻辑像素（zoom = 1）的滚动位置。 */
  scrollPosition(): { left: number; top: number } {
    if (this.pendingScroll) return { ...this.pendingScroll };
    const zoom = this.inputs.zoom();
    return {
      left: (this.scroller?.scrollLeft ?? 0) / zoom,
      top: (this.scroller?.scrollTop ?? 0) / zoom,
    };
  }

  scrollTo(left: number, top: number): void {
    this.pendingScroll = { left: Math.max(0, left), top: Math.max(0, top) };
    this.schedule();
  }

  /** 让 range 完整露出（被冻结区挡住的部分也算没露出）；已在视口内不动。 */
  scrollIntoView(range: XlsxRange): void {
    const g = this.geometry;
    const view = this.view;
    if (!g || !view) return;
    const main = view.panes.find((pane) => pane.pane === "main");
    if (!main) return;
    const zoom = view.zoom;
    const current = this.scrollPosition();
    const next = { ...current };
    const viewW = main.rect.w / zoom;
    const viewH = main.rect.h / zoom;
    if (range.r0 >= g.frozenRows) {
      const top = g.rowTop(range.r0) - g.frozenHeight;
      const bottom = g.rowTop(range.r1 + 1) - g.frozenHeight;
      if (top < current.top) next.top = top;
      else if (bottom > current.top + viewH) next.top = Math.min(top, bottom - viewH);
    }
    if (range.c0 >= g.frozenCols) {
      const left = g.colLeft(range.c0) - g.frozenWidth;
      const right = g.colLeft(range.c1 + 1) - g.frozenWidth;
      if (left < current.left) next.left = left;
      else if (right > current.left + viewW) next.left = Math.min(left, right - viewW);
    }
    if (next.left !== current.left || next.top !== current.top) this.scrollTo(next.left, next.top);
  }

  schedule(): void {
    if (this.raf || typeof requestAnimationFrame === "undefined") return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.frame();
    });
  }

  /** 占位块尺寸（CSS 像素）：滚到底时最后一行刚好贴着视口底边。 */
  spacerSize(): { width: number; height: number } {
    const g = this.geometry;
    const zoom = this.inputs.zoom();
    if (!g) return { width: 0, height: 0 };
    return {
      width: g.rowHeaderWidth * zoom + g.totalWidth * zoom,
      height: XLSX_COL_HEADER_HEIGHT_PX * zoom + g.totalHeight * zoom,
    };
  }

  readCell(row: number, col: number): XlsxCellRead {
    const { session, sheetId } = this.inputs;
    const own = this.inputs.cellSource()?.cell(sheetId, row, col);
    return own !== undefined ? own : session.blockCache.peekCell(sheetId, row, col);
  }

  private frame(): void {
    const { scroller, canvases, geometry } = this;
    if (!scroller || !canvases || !geometry) return;
    const zoom = this.inputs.zoom();
    if (this.pendingScroll) {
      scroller.scrollLeft = this.pendingScroll.left * zoom;
      scroller.scrollTop = this.pendingScroll.top * zoom;
      this.pendingScroll = null;
    }
    const scroll = { left: scroller.scrollLeft, top: scroller.scrollTop };
    const size = { width: scroller.clientWidth, height: scroller.clientHeight };
    const view = computeViewport(geometry, size, scroll, zoom);
    this.view = view;
    const { session, sheetId } = this.inputs;
    const visible = visibleRange(view);
    if (visible) session.blockCache.ensure(sheetId, visible, scrollDir(this.lastScroll, scroll));
    for (const pane of view.panes) {
      if (pane.pane !== "main") touchBlocks(session.blockCache, sheetId, pane.rows, pane.cols);
    }
    this.lastScroll = scroll;
    const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
    const palette = readCanvasPalette();
    const content = prepare(canvases.content, size.width, size.height, dpr);
    const overlay = prepare(canvases.overlay, size.width, size.height, dpr);
    const headers = prepare(canvases.headers, size.width, size.height, dpr);
    const selection = this.inputs.selection();
    if (content) {
      drawCells(
        content,
        view,
        withCf(
          {
            cell: (row, col) => this.readCell(row, col),
            style: (styleId) => session.styleOf(styleId),
            defaultFont: session.open.defaultFont,
            showGridLines: this.inputs.showGridLines(),
          },
          cfLookup(session.blockCache, sheetId, session.open.dxfs),
          palette,
        ),
        palette,
      );
      if (this.inputs.filterButtons()) drawFilterButtons(content, view, palette);
    }
    if (overlay) {
      const helpers: XlsxViewportHelpers = {
        rangeRects: (range) => rangeRects(view, range),
        scale: zoom * dpr,
        palette,
      };
      drawOverlay(
        overlay,
        view,
        selection,
        this.inputs.clipboard(),
        sheetId,
        palette,
        this.inputs.decorations(),
        helpers,
      );
    }
    if (headers) drawHeaders(headers, view, selection.object ? [] : selection.ranges, palette);
    for (const listener of [...this.frameListeners]) listener();
  }
}
