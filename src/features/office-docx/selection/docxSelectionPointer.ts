/**
 * 鼠标拖选与 Shift+点击。按下就接管（preventDefault），不让浏览器的原生拖选和自建选区抢：
 * 同一段里由 engine 设成原生选区（批注按钮、段内复制照旧可用），跨段时改画自建高亮、焦点交给接收框。
 * 双击（detail ≥ 2）不接管：仍由段落进入编辑。页眉页脚、按钮、批注栏里的按下不接管。
 */
import type { MouseEvent as ReactMouseEvent } from "react";

import { HEADER_FOOTER_LAYER_SELECTOR } from "../ui/docxHeaderFooterLayer";
import {
  DOCX_SELECTION_DRAG_THRESHOLD_PX,
  DOCX_SELECTION_EDGE_INSET_PX,
  DOCX_SELECTION_IGNORE_SELECTOR,
  DOCX_SNAP_BIAS,
} from "./docxSelectionConstants";
import { bodyParagraphOf, pointFromClient } from "./docxSelectionDom";
import { activeEditingHost, nativeEnds, type DocxSelectionEngine } from "./docxSelectionEngine";
import { isValidPoint } from "./docxSelectionModel";
import type { DocxPoint } from "./docxSelectionTypes";

const PRIMARY_BUTTON = 0;
const SINGLE_CLICK = 1;

function clampToRoot(root: HTMLElement, x: number, y: number): { x: number; y: number } {
  const rect = root.getBoundingClientRect();
  const inset = DOCX_SELECTION_EDGE_INSET_PX;
  return {
    x: Math.min(Math.max(x, rect.left + inset), rect.right - inset),
    y: Math.min(Math.max(y, rect.top + inset), rect.bottom - inset),
  };
}

/** 拖出滚动区上下沿时每帧滚动的距离：等于鼠标越出的像素。 */
function overflowY(root: HTMLElement, y: number): number {
  const rect = root.getBoundingClientRect();
  if (y < rect.top) return y - rect.top;
  if (y > rect.bottom) return y - rect.bottom;
  return 0;
}

interface PointerHit {
  point: DocxPoint;
  /** 鼠标下的那份段落副本（跨页段落有两份）；落在段外时为 null。 */
  copy: HTMLElement | null;
}

function pointAt(
  engine: DocxSelectionEngine,
  x: number,
  y: number,
  forward: boolean,
): PointerHit | null {
  const root = engine.root();
  const model = engine.model();
  if (!root || !model) return null;
  const at = clampToRoot(root, x, y);
  const bias = forward ? DOCX_SNAP_BIAS.AFTER : DOCX_SNAP_BIAS.BEFORE;
  const point = pointFromClient(root, at.x, at.y, bias);
  // 视图拼接段（最终 / 原始视图里几段接成一段）的 id 不在 model 里，当作取不到。
  if (!point || !isValidPoint(model, point)) return null;
  const copy = bodyParagraphOf(document.elementFromPoint(at.x, at.y));
  return { point, copy: copy?.dataset.docxBlockId === point.paragraphId ? copy : null };
}

function shiftAnchor(engine: DocxSelectionEngine): DocxPoint | null {
  const current = engine.current();
  if (current) return current.anchor;
  const host = activeEditingHost();
  return host ? (nativeEnds(host)?.anchor ?? null) : null;
}

/** 同一份段落副本里用原生选区；跨段（或同一段跨了两页的副本）画自建高亮。 */
function showEnds(
  engine: DocxSelectionEngine,
  anchor: DocxPoint,
  anchorCopy: HTMLElement | null,
  focus: PointerHit,
): void {
  const single =
    anchor.paragraphId === focus.point.paragraphId &&
    (!anchorCopy || !focus.copy || anchorCopy === focus.copy);
  engine.select(anchor, focus.point, {
    native: single,
    nativeCopy: anchorCopy ?? focus.copy,
    focusSink: !single,
  });
}

/** 挂在纸面滚动容器的 onMouseDown 上。 */
export function startPointerSelection(
  event: ReactMouseEvent<HTMLElement>,
  engine: DocxSelectionEngine,
): void {
  if (event.button !== PRIMARY_BUTTON || event.detail > SINGLE_CLICK) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const ignored =
    target.closest(DOCX_SELECTION_IGNORE_SELECTOR) ?? target.closest(HEADER_FOOTER_LAYER_SELECTOR);
  if (ignored) return;
  const origin = pointAt(engine, event.clientX, event.clientY, true);
  if (!origin) {
    engine.clear(false);
    return;
  }
  event.preventDefault();
  const extended = event.shiftKey ? shiftAnchor(engine) : null;
  const anchor = extended ?? origin.point;
  const anchorCopy = extended ? null : origin.copy;
  const startX = event.clientX;
  const startY = event.clientY;
  let dragging = extended !== null;
  let lastX = startX;
  let lastY = startY;
  let frame = 0;
  if (dragging) showEnds(engine, anchor, anchorCopy, origin);
  else engine.select(anchor, anchor, { native: true, nativeCopy: anchorCopy });

  const extendTo = (x: number, y: number) => {
    const forward = y > startY || (y === startY && x >= startX);
    const hit = pointAt(engine, x, y, forward);
    if (hit) showEnds(engine, anchor, anchorCopy, hit);
  };
  const autoScroll = () => {
    frame = 0;
    const root = engine.root();
    const dy = root ? overflowY(root, lastY) : 0;
    if (!root || dy === 0) return;
    root.scrollBy(0, dy);
    extendTo(lastX, lastY);
    frame = requestAnimationFrame(autoScroll);
  };
  const onMove = (move: MouseEvent) => {
    lastX = move.clientX;
    lastY = move.clientY;
    const distance = Math.hypot(lastX - startX, lastY - startY);
    if (!dragging && distance < DOCX_SELECTION_DRAG_THRESHOLD_PX) return;
    dragging = true;
    move.preventDefault();
    extendTo(lastX, lastY);
    if (!frame) frame = requestAnimationFrame(autoScroll);
  };
  const onUp = () => {
    window.removeEventListener("mousemove", onMove, true);
    window.removeEventListener("mouseup", onUp, true);
    if (frame) cancelAnimationFrame(frame);
    engine.settle();
  };
  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("mouseup", onUp, true);
}
