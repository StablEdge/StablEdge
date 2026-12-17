/**
 * 应用内"工作区对象引用"拖拽（左侧栏对话行为拖拽源）。
 *
 * 与 `localFileDrag.ts` 同一原因走纯指针事件（Tauri WebView 拦截原生拖放，HTML5
 * `drop` 不触发）：拖拽源记录一组 {@link ContextReference}，跟随光标显示幽灵标签，
 * 松手命中聊天输入卡片即投递为引用 chip。聊天输入框优先；调用方还可以通过
 * `resolveDropTarget` 声明额外落点（如侧栏分组），这里只负责高亮与松手回调，
 * 落点规则留在调用方。其余位置松手即取消。
 *
 * 编辑器标签拖进输入框不走这里：标签条自带指针拖拽（分屏 / 跨 pane 移动），由
 * `tabDropZone.ts` 在同一次拖拽里把"落在输入框"当作一种落点处理。
 */
import type { ContextReference } from "../entities/chat";
import {
  DRAG_THRESHOLD_PX,
  GHOST_CURSOR_OFFSET_PX,
  createGhost,
  deliverReferencesToChat,
  isOverChatDropzone,
  setChatDropActive,
} from "./localFileDrag";

/** 拖拽经过可接受落点时打在落点元素上的属性；样式用 `data-[drop-active=true]:` 变体。 */
export const DROP_ACTIVE_ATTR = "data-drop-active";

/** 调用方声明的一个落点：`element` 用于高亮，松手时调用 `drop`。 */
export interface DragDropCandidate {
  element: HTMLElement;
  drop: () => void;
}

export interface ContextReferenceDragOptions {
  /** 按光标位置解析额外落点；返回 `null` 表示此处不可放。聊天输入框优先于它。 */
  resolveDropTarget?: (x: number, y: number) => DragDropCandidate | null;
  /** 越过阈值、真正进入拖拽时回调（调用方可借此登记互斥的拖拽状态）。 */
  onDragStart?: () => void;
  /** 进入过拖拽的这次拖拽结束（松手）后回调，先于落点 `drop`。 */
  onDragEnd?: () => void;
}

/**
 * 在指针按下时开始一次引用拖拽。仅当位移超过阈值才真正进入拖拽，因此不影响
 * 点击 / 右键；拖拽源应同时 `draggable={false}` 禁用原生 DnD。
 */
export function startContextReferenceDrag(
  refs: ContextReference[],
  startX: number,
  startY: number,
  options: ContextReferenceDragOptions = {},
): void {
  if (refs.length === 0) return;
  let dragging = false;
  let ghost: HTMLDivElement | null = null;
  const label = refs.length > 1 ? `${refs.length} 项` : refs[0].title;
  let active: DragDropCandidate | null = null;

  const setActive = (next: DragDropCandidate | null) => {
    if (active?.element !== next?.element) {
      active?.element.removeAttribute(DROP_ACTIVE_ATTR);
      next?.element.setAttribute(DROP_ACTIVE_ATTR, "true");
    }
    active = next;
  };

  const resolve = (x: number, y: number): DragDropCandidate | null =>
    isOverChatDropzone(x, y) ? null : (options.resolveDropTarget?.(x, y) ?? null);

  const moveGhost = (x: number, y: number) => {
    if (ghost) {
      ghost.style.left = `${x + GHOST_CURSOR_OFFSET_PX}px`;
      ghost.style.top = `${y + GHOST_CURSOR_OFFSET_PX}px`;
    }
  };

  const onMove = (ev: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      options.onDragStart?.();
      ghost = createGhost(label);
      document.body.style.userSelect = "none";
      window.getSelection?.()?.removeAllRanges();
    }
    moveGhost(ev.clientX, ev.clientY);
    setChatDropActive(isOverChatDropzone(ev.clientX, ev.clientY));
    setActive(resolve(ev.clientX, ev.clientY));
  };

  const onUp = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    document.body.style.userSelect = "";
    ghost?.remove();
    setChatDropActive(false);
    setActive(null);
    if (!dragging) return;
    options.onDragEnd?.();
    if (isOverChatDropzone(ev.clientX, ev.clientY)) {
      deliverReferencesToChat(refs);
      return;
    }
    resolve(ev.clientX, ev.clientY)?.drop();
  };

  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
}
