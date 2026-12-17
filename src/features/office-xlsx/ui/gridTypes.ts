/**
 * XlsxCanvasGrid 的 props 和给编辑浮层、装饰、各批用的 API（设计附录 A.4）。
 * 坐标：cellRect / XlsxRect 都是网格容器内的 CSS 像素（已算冻结和滚动）；行列 0 基。
 */
import type { ReactNode, RefObject } from "react";

import type {
  XlsxBlockCell,
  XlsxCellStyle,
  XlsxRange,
  XlsxSheetObject,
  XlsxSpan,
} from "../../../generated/commands";
import type { XlsxCanvasPalette } from "../canvas/canvasTheme";
import type { XlsxViewport } from "../canvas/viewport";
import type { XlsxCellRead } from "../data/blockCacheTypes";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type {
  XlsxCellPos,
  XlsxSelection,
  XlsxSelectionAction,
} from "../interaction/selectionTypes";
import type { XlsxPane, XlsxPaneRect, XlsxRect } from "./gridPane";

export type { XlsxPane, XlsxPaneRect, XlsxRect } from "./gridPane";

/**
 * 一个方向（行或列）的整表布局，逻辑像素（zoom = 1，表格坐标，不含表头、不扣滚动）。
 * 隐藏、被筛掉的行列 size 为 0；indexAt 超出范围时夹在 [0, 最后一个]。A.8 11-20 16:1x 追加（批 4 提）。
 */
export type XlsxAxis = {
  start(index: number): number;
  size(index: number): number;
  indexAt(px: number): number;
};

export type XlsxHitArea = "cell" | "rowHeader" | "colHeader" | "corner" | "object" | "filterButton";
export type XlsxHit = {
  area: XlsxHitArea;
  row: number;
  col: number;
  pane: XlsxPane;
  objectId?: string;
};

/** interceptPointerDown 返回它就接管这次按下（网格不改选区）。 */
export type XlsxPointerDrag = {
  move(hit: XlsxHit, e: PointerEvent): void;
  end(hit: XlsxHit | null, e: PointerEvent): void;
  cancel(): void;
};

/** 复制 / 剪切虚线框：批 1 的 Ctrl+C 设 cut=false，批 2 的 Ctrl+X 设 cut=true。 */
export type XlsxClipboardMark = { sheetId: string; range: XlsxRange; cut: boolean };

/** 额外的格子数据来源，优先级高于块缓存（批 2 的乐观值）；version 变了就重画。 */
export type XlsxCellSource = {
  cell(sheetId: string, row: number, col: number): XlsxBlockCell | undefined;
  version: number;
};

export type XlsxViewportHelpers = {
  /** range 分到各冻结区后的矩形（容器坐标）。 */
  rangeRects(range: XlsxRange): XlsxPaneRect[];
  /** = zoom × devicePixelRatio */
  scale: number;
  palette: XlsxCanvasPalette;
};

/** 叠加画布的装饰（复制虚线、查找命中、Agent 改动闪烁、公式引用着色），按 order 从小到大画。 */
export type XlsxOverlayDecoration = {
  id: string;
  order: number;
  draw(ctx: CanvasRenderingContext2D, view: XlsxViewportHelpers): void;
};

export interface XlsxGridApi {
  readonly sheetId: string;
  selection(): XlsxSelection;
  dispatch(action: XlsxSelectionAction): void;
  /** 合并格给整块；滚出可见区或被冻结区遮住返回 null。 */
  cellRect(pos: XlsxCellPos): XlsxPaneRect | null;
  scrollIntoView(pos: XlsxCellPos): void;
  /** 导航键交给网格；返回 true 表示已处理（调用方 preventDefault）。组字中不要调用。 */
  handleNavKey(e: KeyboardEvent): boolean;
  cellAt(pos: XlsxCellPos): XlsxCellRead;
  styleOf(styleId: number): XlsxCellStyle;
  /** 每帧绘制完成后回调（同一个 requestAnimationFrame）；返回取消订阅。 */
  onFrame(listener: () => void): () => void;
  requestRepaint(): void;
  clipboardMark(): XlsxClipboardMark | null;
  setClipboardMark(mark: XlsxClipboardMark | null): void;
  /** 筛选结果（可见行区间）；null = 取消筛选。 */
  setRowVisibility(visibleRows: XlsxSpan[] | null): void;
  /** 网格根 div（批 4 在上面挂 Ctrl+滚轮和 Ctrl+Alt+= / - 缩放键）。A.8 11-19 16:2x 追加。 */
  rootElement(): HTMLElement | null;
  /** 可滚动区的滚动位置，逻辑像素（zoom = 1 时的坐标）。 */
  scrollPosition(): { left: number; top: number };
  /** 逻辑像素；zoom prop 变化后、下一次 onFrame 之前调用的，和新 zoom 在同一帧生效。 */
  scrollTo(left: number, top: number): void;
  /** 可滚动区左上角在根元素里的坐标（已扣掉表头和冻结区），CSS 像素（不乘 devicePixelRatio，可直接和 clientX − getBoundingClientRect().left 相减）。 */
  bodyOrigin(): { x: number; y: number };
  /** 整表行列布局；布局还没取到时 null。A.8 11-20 16:1x 追加。 */
  axes(): { cols: XlsxAxis; rows: XlsxAxis } | null;
  /** 当前帧的视口（缩放、冻结、四个窗格）；只读快照，onFrame 里取。批 3 对象层用，A.8 11-20 20:xx 提。 */
  viewport(): XlsxViewport | null;
}

export type XlsxCanvasGridProps = {
  session: XlsxSessionHandle;
  sheetId: string;
  /** 大表只读入口传 true；XlsxCellEditor 收到后只做导航、复制、读屏。 */
  readOnly: boolean;
  /** 网格上方的 DOM 层（横幅、提示条），批 2 用。 */
  renderOverlay?: (api: XlsxGridApi) => ReactNode;
  cellSource?: XlsxCellSource;
  /** 点中画布上的筛选按钮；批 2 弹 XlsxFilterDropdown，结果交给 api.setRowVisibility。 */
  onFilterButton?: (col: number, rect: XlsxRect) => void;
  /** 对象选中框；不传时批 1 画只读选择框，批 4 传带手柄和拖动的版本。 */
  renderObjectSelection?: (obj: XlsxSheetObject, rect: XlsxRect, api: XlsxGridApi) => ReactNode;
  /** 默认 1；批 4 接 Ctrl+滚轮。 */
  zoom?: number;
  /** 格子区 pointerdown 先问它；返回拖动处理器就接管，返回 null 走默认选格。 */
  interceptPointerDown?: (hit: XlsxHit, e: PointerEvent) => XlsxPointerDrag | null;
  decorations?: XlsxOverlayDecoration[];
  onSelectionChange?: (sel: XlsxSelection) => void;
  /** 批 3 */
  onContextMenu?: (hit: XlsxHit, clientXY: { x: number; y: number }) => void;
  /** 批 3 */
  onHeaderResize?: (axis: "row" | "col", index: number, sizePx: number) => void;
  /** 把 XlsxGridApi 交给容器（XlsxEditorBody 传给批 4 的 useXlsxPolishGridProps）；卸载时置 null。A.8 11-19 追加。 */
  apiRef?: RefObject<XlsxGridApi | null>;
};
