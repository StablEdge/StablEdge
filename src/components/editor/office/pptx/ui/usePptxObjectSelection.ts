/**
 * 画布上的对象选择：单击选中、Shift / Ctrl + 单击加选减选、按住拖出虚线框框选、
 * Ctrl+A 全选、Esc 取消。
 *
 * - 对象不能拖动，所以按在任何非文字处起拖都是画框（包括按在图片、形状上）；铺满整页的
 *   底图不会挡住框选。单击的选中放在松开鼠标时做，起拖时不会先闪一下「选中了底图」。
 * - 拖动过程中，完整落在框里的对象实时进入选区；按住 Shift / Ctrl 拖是在原选区上追加。
 * - 虚线框直接改 DOM 样式、不进 React 状态：鼠标每动一下都重渲染整张幻灯片会卡，
 *   只有框住的对象变了才通知上层更新选区。
 * - 不带修饰键按在文字上：不处理，仍是原来的「点文字直接打字」。正在打字的那一段里
 *   Shift + 单击是扩选文字，也不处理。
 * - 文字被排在上面的图片或带填充的形状盖住时（画在上面的 SVG 不接鼠标，指针下的节点仍是
 *   那段文字），不算按在文字上：选中的是盖在上面的对象。
 */
import { useEffect, useRef } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  RefObject,
} from "react";
import {
  ESCAPE_KEY,
  leaveEditingToPagingRoot,
} from "../../../../../features/editor/doc-key-paging";
import {
  boxBetween,
  isTextCoveredAt,
  MARQUEE_DRAG_THRESHOLD_PX,
  mergeObjects,
  objectRefs,
  objectsInside,
  PPTX_CANVAS_CONTROL_ATTR,
  topObjectAt,
  type CanvasPoint,
} from "../editing/pptxMarquee";
import {
  NO_SELECTION,
  objectsSelection,
  selectedObjects,
  toggleObject,
  type PptxObjectRef,
  type PptxSelection,
} from "../editing/pptxSelection";
import type { PptxRenderItem, ShapeBox } from "../render/pptxShapeTreeRenderer";

/** `MouseEvent.button` 的主键（左键）。 */
const PRIMARY_BUTTON = 0;
const SELECT_ALL_KEY = "a";
/** 可就地编辑的文字（`PptxParagraphRow` 的段落节点）。 */
const EDITABLE_TEXT_SELECTOR = '[contenteditable="true"]';
const CANVAS_CONTROL_SELECTOR = `[${PPTX_CANVAS_CONTROL_ATTR}]`;

interface PptxObjectSelectionOptions {
  canvasRef: RefObject<HTMLDivElement | null>;
  /** 当前页的渲染项（由底到顶）。 */
  items: PptxRenderItem[];
  /** 当前页的页码（`PptxSlide.index`）；没有幻灯片时为 null。 */
  slideIndex: number | null;
  selection: PptxSelection;
  onSelect: (selection: PptxSelection) => void;
}

export interface PptxObjectSelection {
  /** 虚线框节点（放在画布里、绝对定位、默认 hidden）；拖动时由这里改它的位置和显隐。 */
  marqueeRef: RefObject<HTMLDivElement | null>;
  /** 挂在画布滚动容器上（捕获阶段，先于段落自己的 mousedown）。 */
  onMouseDownCapture: (event: ReactMouseEvent<HTMLDivElement>) => void;
  /** 挂在编辑器根节点上；处理了这次按键返回 true。 */
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => boolean;
}

function editableTextAt(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest(EDITABLE_TEXT_SELECTOR) : null;
}

function isOnCanvasControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(CANVAS_CONTROL_SELECTOR) !== null;
}

/** 按下的位置是否落在滚动容器自己的滚动条上（拖滚动条不是框选）。 */
function isOnScrollbar(scroller: HTMLElement, clientX: number, clientY: number): boolean {
  const rect = scroller.getBoundingClientRect();
  const barWidth = scroller.offsetWidth - scroller.clientWidth;
  const barHeight = scroller.offsetHeight - scroller.clientHeight;
  return (
    (barWidth > 0 && clientX >= rect.right - barWidth) ||
    (barHeight > 0 && clientY >= rect.bottom - barHeight)
  );
}

/** 指针 → 画布坐标；先夹到滚动容器的可见区域内，虚线框不会把滚动区撑大。 */
export function canvasPointOf(
  canvas: HTMLElement,
  scroller: HTMLElement,
  clientX: number,
  clientY: number,
): CanvasPoint {
  const view = scroller.getBoundingClientRect();
  const x = Math.min(Math.max(clientX, view.left), view.left + scroller.clientWidth);
  const y = Math.min(Math.max(clientY, view.top), view.top + scroller.clientHeight);
  const rect = canvas.getBoundingClientRect();
  return { x: x - rect.left, y: y - rect.top };
}

/** 一次按压（按下左键到松开）。 */
interface Press {
  /** 结束这次按压并摘掉 window 监听；返回当时是否正在拖框。 */
  end: () => boolean;
  /** 按下鼠标之前的选区（拖框中按 Esc 时恢复它）。 */
  before: PptxSelection;
}

/** 把虚线框摆到 `box`（画布坐标）；传 null 收起。 */
function placeMarquee(el: HTMLElement | null, box: ShapeBox | null): void {
  if (!el) return;
  el.hidden = box === null;
  if (!box) return;
  el.style.left = `${box.leftPx}px`;
  el.style.top = `${box.topPx}px`;
  el.style.width = `${box.widthPx}px`;
  el.style.height = `${box.heightPx}px`;
}

function keysOf(objects: PptxObjectRef[]): string {
  return objects.map((object) => object.key).join("\n");
}

export function usePptxObjectSelection({
  canvasRef,
  items,
  slideIndex,
  selection,
  onSelect,
}: PptxObjectSelectionOptions): PptxObjectSelection {
  const marqueeRef = useRef<HTMLDivElement | null>(null);
  /** 进行中的按压；没有为 null。 */
  const pressRef = useRef<Press | null>(null);

  useEffect(
    () => () => {
      pressRef.current?.end();
    },
    [],
  );

  const onMouseDownCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current;
    const scroller = event.currentTarget;
    if (event.button !== PRIMARY_BUTTON || slideIndex === null || !canvas) return;
    const page = slideIndex;
    if (isOnScrollbar(scroller, event.clientX, event.clientY)) return;
    if (isOnCanvasControl(event.target)) return;
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    const start = canvasPointOf(canvas, scroller, event.clientX, event.clientY);
    const editable = isTextCoveredAt(items, start) ? null : editableTextAt(event.target);
    if (editable && (!additive || editable === document.activeElement)) return;

    // 不让浏览器开始选字；焦点交给编辑器根节点：正在编辑的段落随之失焦提交，之后键盘可用。
    event.preventDefault();
    leaveEditingToPagingRoot(scroller);
    pressRef.current?.end();

    const all = objectRefs(items);
    const hit = topObjectAt(items, start);
    if (editable) {
      // Shift / Ctrl + 单击文字：加选所在对象，不进入打字。
      event.stopPropagation();
      if (hit) onSelect(toggleObject(selection, page, hit, all));
      return;
    }

    const origin = { x: event.clientX, y: event.clientY };
    const base = additive ? selectedObjects(selection, all) : [];
    let dragging = false;
    let lastKeys = keysOf(selectedObjects(selection, all));

    const onMove = (e: MouseEvent) => {
      if (!dragging) {
        const moved = Math.hypot(e.clientX - origin.x, e.clientY - origin.y);
        if (moved <= MARQUEE_DRAG_THRESHOLD_PX) return;
        dragging = true;
      }
      const region = boxBetween(start, canvasPointOf(canvas, scroller, e.clientX, e.clientY));
      placeMarquee(marqueeRef.current, region);
      const next = mergeObjects(base, objectsInside(items, region));
      const keys = keysOf(next);
      if (keys === lastKeys) return;
      lastKeys = keys;
      onSelect(objectsSelection(page, next));
    };
    const onUp = () => {
      // 拖过框：选区已在拖动中更新。没拖：按单击处理。
      if (pressRef.current?.end()) return;
      if (additive) {
        if (hit) onSelect(toggleObject(selection, page, hit, all));
        return;
      }
      onSelect(hit ? objectsSelection(page, [hit]) : NO_SELECTION);
    };
    const end = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      pressRef.current = null;
      placeMarquee(marqueeRef.current, null);
      return dragging;
    };
    pressRef.current = { end, before: selection };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): boolean => {
    if (slideIndex === null || editableTextAt(event.target)) return false;
    if (event.key === ESCAPE_KEY) {
      // 拖框中按 Esc：取消这次拖框，选区回到按下鼠标之前。否则清空选区。
      const press = pressRef.current;
      const wasDragging = press?.end() ?? false;
      if (!wasDragging && selection.kind === "none") return false;
      event.preventDefault();
      event.stopPropagation();
      onSelect(press && wasDragging ? press.before : NO_SELECTION);
      return true;
    }
    const selectAll =
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === SELECT_ALL_KEY;
    if (!selectAll) return false;
    event.preventDefault();
    onSelect(objectsSelection(slideIndex, objectRefs(items)));
    return true;
  };

  return { marqueeRef, onMouseDownCapture, onKeyDown };
}
