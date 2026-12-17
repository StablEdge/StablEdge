/**
 * 画布与缩略图上的右键：认出右键落在什么上、按定版规则改选区、记下要弹的菜单。
 *
 * - 右键按下时先看是不是落在「正在打字」的那段文字上：是就弹文字菜单，浏览器照常处理
 *   光标和选字；不是就挡掉默认动作并截停，免得右键把一段没在编辑的文字点进打字状态，
 *   或被段落的按下处理改掉选区。
 * - 弹对象 / 空白菜单前让正在打字的段落失焦提交（和左键点到别处一样）。
 * - `enabled` 为 false 时什么都不做，右键交还给全局编辑菜单（不传菜单插槽时行为不变）。
 */
import { useCallback, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, RefObject } from "react";
import { leaveEditingToPagingRoot } from "../../../../../features/editor/doc-key-paging";
import { resolveEditTarget, type EditTarget } from "../../../../../shared/ui/editMenu";
import { isTextCoveredAt, PPTX_CANVAS_CONTROL_ATTR } from "../editing/pptxMarquee";
import type { PptxSelection } from "../editing/pptxSelection";
import type { PptxRenderItem } from "../render/pptxShapeTreeRenderer";
import { canvasPointOf } from "../ui/usePptxObjectSelection";
import {
  PPTX_EDITABLE_TEXT_SELECTOR,
  PPTX_MENU_TARGET,
  SECONDARY_BUTTON,
} from "./pptxContextMenuConstants";
import { resolveCanvasMenu, type PptxMenuState } from "./pptxContextMenuTarget";

interface PptxContextMenuOptions {
  enabled: boolean;
  canvasRef: RefObject<HTMLDivElement | null>;
  items: PptxRenderItem[];
  /** 当前页页码；没有幻灯片时为 null。 */
  slideIndex: number | null;
  selection: PptxSelection;
  onSelect: (selection: PptxSelection) => void;
  onSelectSlide: (index: number) => void;
}

export interface PptxContextMenuControls {
  menu: PptxMenuState | null;
  close: () => void;
  /** 挂在画布滚动容器上（捕获阶段）。 */
  onMouseDownCapture: (event: ReactMouseEvent<HTMLDivElement>) => void;
  /** 挂在画布滚动容器上。 */
  onCanvasContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  /** 缩略图右键。 */
  onThumbContextMenu: (slideIndex: number, event: ReactMouseEvent<HTMLElement>) => void;
}

function editableTextAt(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element
    ? target.closest<HTMLElement>(PPTX_EDITABLE_TEXT_SELECTOR)
    : null;
}

function isOnCanvasControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${PPTX_CANVAS_CONTROL_ATTR}]`) !== null;
}

export function usePptxContextMenu({
  enabled,
  canvasRef,
  items,
  slideIndex,
  selection,
  onSelect,
  onSelectSlide,
}: PptxContextMenuOptions): PptxContextMenuControls {
  const [menu, setMenu] = useState<PptxMenuState | null>(null);
  /** 右键按下时落点那段文字是否正在打字；键盘弹菜单（没有按下）时为 null。 */
  const pressedOnEditingRef = useRef<boolean | null>(null);
  const close = useCallback(() => setMenu(null), []);

  /** 落点上看得见、可打字的那段文字（被图片或带填充的图形盖住的不算）。 */
  const visibleEditableAt = (event: ReactMouseEvent<HTMLDivElement>): HTMLElement | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const point = canvasPointOf(canvas, event.currentTarget, event.clientX, event.clientY);
    return isTextCoveredAt(items, point) ? null : editableTextAt(event.target);
  };

  const onMouseDownCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!enabled || event.button !== SECONDARY_BUTTON) return;
    const editable = visibleEditableAt(event);
    const editing = editable !== null && editable === document.activeElement;
    pressedOnEditingRef.current = editing;
    if (!editable || editing) return;
    // 段落自己的按下处理会把选区改成「这一段」：多选里右键其中一个对象时多选就丢了。
    event.preventDefault();
    event.stopPropagation();
  };

  const onCanvasContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current;
    const pressed = pressedOnEditingRef.current;
    pressedOnEditingRef.current = null;
    if (!enabled || slideIndex === null || !canvas || isOnCanvasControl(event.target)) return;
    event.preventDefault();
    const scroller = event.currentTarget;
    const editable = visibleEditableAt(event);
    const editing = editable !== null && (pressed ?? editable === document.activeElement);
    const editingText: EditTarget | null = editing ? resolveEditTarget(event.target) : null;
    if (!editingText) leaveEditingToPagingRoot(scroller);
    const resolved = resolveCanvasMenu({
      slideIndex,
      items,
      selection,
      point: canvasPointOf(canvas, scroller, event.clientX, event.clientY),
      editingText,
    });
    if (resolved.selection !== selection) onSelect(resolved.selection);
    setMenu({ x: event.clientX, y: event.clientY, target: resolved.target });
  };

  const onThumbContextMenu = (index: number, event: ReactMouseEvent<HTMLElement>) => {
    if (!enabled) return;
    event.preventDefault();
    // 和 PowerPoint 一样：右键缩略图先翻到那一页（翻页会清空选区）。
    onSelectSlide(index);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      target: { kind: PPTX_MENU_TARGET.THUMB, slideIndex: index },
    });
  };

  return { menu, close, onMouseDownCapture, onCanvasContextMenu, onThumbContextMenu };
}
