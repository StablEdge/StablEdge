/**
 * 网格的指针输入（设计 §3.6）：按中筛选按钮且有 onFilterButton 时只交给它；否则先问
 * interceptPointerDown，没人接管就按命中位置改选区，拖动时 dispatch drag；拖出视口边缘时自动滚动。
 * 右键交 onContextMenu。macOS 上 ⌃+左键等同右键（系统随后发 contextmenu），按下时同样只聚焦、不改选区。
 */
import { isMacOS } from "../../../platform/os";
import { hitFilterButton } from "../canvas/filterButtons";
import { hitTest, type XlsxHitPoint } from "../canvas/viewport";
import type { XlsxGridRenderer } from "../canvas/gridRenderer";
import type { XlsxCellPos, XlsxSelectionAction } from "../interaction/selectionTypes";
import type { XlsxHit, XlsxPointerDrag, XlsxRect } from "./gridTypes";

const PRIMARY_BUTTON = 0;
const SECONDARY_BUTTON = 2;
/** 拖到离边缘多近开始自动滚（CSS 像素）和每帧滚多少。 */
const AUTO_SCROLL_EDGE_PX = 24;
const AUTO_SCROLL_STEP_PX = 24;
const AUTO_SCROLL_INTERVAL_MS = 30;

/** 网格 props 里和指针有关的回调；每次事件现取，props 变了不用重挂。 */
export type XlsxPointerHandlers = {
  interceptPointerDown?: (hit: XlsxHit, e: PointerEvent) => XlsxPointerDrag | null;
  onContextMenu?: (hit: XlsxHit, clientXY: { x: number; y: number }) => void;
  onFilterButton?: (col: number, rect: XlsxRect) => void;
};

export type XlsxPointerDeps = {
  renderer: XlsxGridRenderer;
  root(): HTMLElement | null;
  dispatch(action: XlsxSelectionAction): void;
  focusEditor(): void;
  handlers(): XlsxPointerHandlers;
};

function toHit(point: XlsxHitPoint): XlsxHit {
  if (point.area === "corner") return { area: "corner", row: 0, col: 0, pane: "topLeft" };
  if (point.area === "colHeader")
    return { area: "colHeader", row: 0, col: point.col, pane: point.pane };
  if (point.area === "rowHeader")
    return { area: "rowHeader", row: point.row, col: 0, pane: point.pane };
  return { area: "cell", row: point.row, col: point.col, pane: point.pane };
}

function locate(
  deps: XlsxPointerDeps,
  e: MouseEvent,
): { hit: XlsxHit; x: number; y: number } | null {
  const root = deps.root();
  const view = deps.renderer.view;
  if (!root || !view) return null;
  const box = root.getBoundingClientRect();
  const x = e.clientX - box.left;
  const y = e.clientY - box.top;
  const point = hitTest(view, x, y);
  return point ? { hit: toHit(point), x, y } : null;
}

function downAction(hit: XlsxHit, e: PointerEvent): XlsxSelectionAction {
  const pos: XlsxCellPos = { row: hit.row, col: hit.col };
  if (hit.area === "corner") return { type: "selectAll" };
  if (hit.area === "colHeader" && !e.shiftKey)
    return { type: "selectCols", from: hit.col, to: hit.col };
  if (hit.area === "rowHeader" && !e.shiftKey)
    return { type: "selectRows", from: hit.row, to: hit.row };
  return { type: "click", pos, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
}

/**
 * 这次按下是否当右键：右键本身；macOS 上再加 ⌃+左键（系统把它当右键，随后发 contextmenu）。
 * Windows 口径不变：Ctrl+左键仍是左键（归 Ctrl 多选）。
 */
export function isContextPress(
  e: Pick<MouseEvent, "button" | "ctrlKey">,
  mac: boolean = isMacOS(),
): boolean {
  return e.button === SECONDARY_BUTTON || (mac && e.button === PRIMARY_BUTTON && e.ctrlKey);
}

/** 视口边缘的自动滚动量（逻辑像素）。 */
function edgeScroll(deps: XlsxPointerDeps, x: number, y: number): { dx: number; dy: number } {
  const view = deps.renderer.view;
  if (!view) return { dx: 0, dy: 0 };
  const left = view.headerWidth + view.frozenWidth;
  const top = view.headerHeight + view.frozenHeight;
  const step = AUTO_SCROLL_STEP_PX / view.zoom;
  const dx = x > view.width - AUTO_SCROLL_EDGE_PX ? step : x < left ? -step : 0;
  const dy = y > view.height - AUTO_SCROLL_EDGE_PX ? step : y < top ? -step : 0;
  return { dx, dy };
}

/** 挂到 scroller 上；返回卸载函数。 */
export function attachGridPointer(target: HTMLElement, deps: XlsxPointerDeps): () => void {
  let drag: XlsxPointerDrag | null = null;
  let selecting = false;
  let last: PointerEvent | null = null;
  let timer = 0;

  const move = (e: PointerEvent) => {
    last = e;
    const at = locate(deps, e);
    if (drag) {
      if (at) drag.move(at.hit, e);
      return;
    }
    if (!selecting || !at) return;
    deps.dispatch({ type: "drag", pos: { row: at.hit.row, col: at.hit.col } });
  };

  const tick = () => {
    if (!last || (!selecting && !drag)) return;
    const at = locate(deps, last);
    const { dx, dy } = at ? edgeScroll(deps, at.x, at.y) : { dx: 0, dy: 0 };
    if (dx || dy) {
      const pos = deps.renderer.scrollPosition();
      deps.renderer.scrollTo(pos.left + dx, pos.top + dy);
      move(last);
    }
    timer = window.setTimeout(tick, AUTO_SCROLL_INTERVAL_MS);
  };

  const finish = (e: PointerEvent, cancelled: boolean) => {
    window.clearTimeout(timer);
    if (drag) {
      if (cancelled) drag.cancel();
      else drag.end(locate(deps, e)?.hit ?? null, e);
    }
    drag = null;
    selecting = false;
    last = null;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
  };

  const down = (e: PointerEvent) => {
    const at = locate(deps, e);
    if (!at) return;
    if (isContextPress(e)) {
      deps.focusEditor();
      return;
    }
    if (e.button !== PRIMARY_BUTTON) return;
    e.preventDefault();
    deps.focusEditor();
    const handlers = deps.handlers();
    const view = deps.renderer.view;
    const button =
      at.hit.area === "cell" && handlers.onFilterButton && view
        ? hitFilterButton(view, at.hit.row, at.hit.col, at.x, at.y)
        : null;
    if (button) {
      handlers.onFilterButton?.(at.hit.col, button);
      return;
    }
    drag = handlers.interceptPointerDown?.(at.hit, e) ?? null;
    if (!drag) {
      deps.dispatch(downAction(at.hit, e));
      selecting = at.hit.area !== "corner";
    }
    last = e;
    target.setPointerCapture(e.pointerId);
    timer = window.setTimeout(tick, AUTO_SCROLL_INTERVAL_MS);
  };

  const contextMenu = (e: MouseEvent) => {
    const at = locate(deps, e);
    const onContextMenu = deps.handlers().onContextMenu;
    if (!at || !onContextMenu) return;
    e.preventDefault();
    onContextMenu(at.hit, { x: e.clientX, y: e.clientY });
  };

  const up = (e: PointerEvent) => finish(e, false);
  const cancel = (e: PointerEvent) => finish(e, true);
  target.addEventListener("pointerdown", down);
  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", up);
  target.addEventListener("pointercancel", cancel);
  target.addEventListener("contextmenu", contextMenu);
  return () => {
    window.clearTimeout(timer);
    target.removeEventListener("pointerdown", down);
    target.removeEventListener("pointermove", move);
    target.removeEventListener("pointerup", up);
    target.removeEventListener("pointercancel", cancel);
    target.removeEventListener("contextmenu", contextMenu);
  };
}
