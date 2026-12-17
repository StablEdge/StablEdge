/**
 * 按住选中的文字拖动：输入框内换位置，或从对话消息拖进输入框。
 *
 * 与 chip 拖动（`useChipPointerDrag`）同一套做法与外观：不用 HTML5 DnD（Tauri 的
 * `dragDropEnabled` 让页面内 `drop` 不触发），改用指针事件；跟手预览是 chip 样式的
 * `createDragGhost`，落点是同一条品牌色插入光标，放大镜是同一个窗孔外壳，里面只放大
 * 光标两侧几个字。原生的选中文字拖拽在 `dragstart` 处拦掉。
 *
 * 只有按在选区的字上、且位移过 {@link DRAG_THRESHOLD_PX} 才进入拖动；否则什么都不拦，
 * 点击收起选区、双击选词、复制都照旧。输入法组合中不触发。所有挂载的输入框共用一个
 * 全局监听，从消息拖入时落在指针下的那个输入框。
 */
import { useEffect } from "react";
import type React from "react";
import { DRAG_THRESHOLD_PX } from "../../../platform/localFileDrag";
import {
  CHIP_LABEL_CLASS,
  CHIP_NEUTRAL_CLASS,
} from "../../../components/Chat/chatInput/chatInputClasses";
import { THREAD_VIEW_ID_ATTR } from "../composerInsert";
import {
  createDragGhost,
  createTextLoupe,
  type DragGhost,
  type DragLoupe,
} from "./chipDragVisuals";
import { TEXT_DRAG_PREVIEW_MAX_CHARS, TEXT_DRAG_PREVIEW_OFFSET_PX } from "./constants";
import { CHIP_SELECTOR, createDropCaret, placeDropCaret } from "./dropCaret";
import { insertDroppedText, moveTextWithin, restoreSelectionAfterUndo } from "./textDropCommit";
import { pointInRange, textOffsetOf } from "./textOffsets";

const EDITABLE_SELECTOR = "[contenteditable='true'], [contenteditable=''], input, textarea";
const WHITESPACE_RUN = /\s+/g;
const PRIMARY_BUTTON = 0;
/** 拖动中的跟手预览；与 chip 拖动的跟手 chip 同一个工厂。 */
const PREVIEW_ATTR = "data-text-drag-preview";
/** 拖动中禁止新建文本选区：原生拖拽被拦掉后，浏览器会把指针移动当成框选。 */
const DRAGGING_BODY_CLASS = "select-none";

interface DropTarget {
  el: HTMLElement;
  composingRef: React.MutableRefObject<boolean>;
  onMutate: () => void;
}

/** 拖的是哪段字：输入框内（按字偏移记）或消息里（只读，记文字本身）。 */
type DragSource =
  | { kind: "move"; target: DropTarget; start: number; end: number; text: string }
  | { kind: "copy"; text: string };

interface DragSession {
  source: DragSource;
  /** 按下时的选区；取消时原样恢复。 */
  selection: Range;
  startX: number;
  startY: number;
  dragging: boolean;
  /** 当前插入光标所在的输入框。 */
  over: DropTarget | null;
  ghost: DragGhost | null;
  loupe: DragLoupe | null;
  frame: number;
}

const targets = new Set<DropTarget>();
const caret = createDropCaret();
let session: DragSession | null = null;
let suppressClick = false;

function elementOf(node: Node | null): Element | null {
  return node instanceof Element ? node : (node?.parentElement ?? null);
}

function previewChip(text: string): HTMLElement {
  const chip = document.createElement("span");
  chip.className = CHIP_NEUTRAL_CLASS;
  chip.setAttribute(PREVIEW_ATTR, "");
  const label = document.createElement("span");
  label.className = CHIP_LABEL_CLASS;
  const flat = text.replace(WHITESPACE_RUN, " ").trim();
  label.textContent = Array.from(flat).slice(0, TEXT_DRAG_PREVIEW_MAX_CHARS).join("");
  chip.append(label);
  return chip;
}

/** 指针按下处是不是一段可拖的选区；是则返回拖动来源。 */
function sourceAt(event: PointerEvent): DragSource | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!pointInRange(range, event.clientX, event.clientY)) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  const hit = event.target instanceof Node ? event.target : null;
  if (elementOf(hit)?.closest(CHIP_SELECTOR)) return null;
  for (const target of targets) {
    if (!target.el.contains(range.commonAncestorContainer)) continue;
    if (!hit || !target.el.contains(hit)) return null;
    const start = textOffsetOf(target.el, range.startContainer, range.startOffset);
    const end = textOffsetOf(target.el, range.endContainer, range.endOffset);
    return { kind: "move", target, start, end, text };
  }
  const anchor = elementOf(range.commonAncestorContainer);
  if (!anchor?.closest(`[${THREAD_VIEW_ID_ATTR}]`) || anchor.closest(EDITABLE_SELECTOR)) {
    return null;
  }
  return { kind: "copy", text };
}

/** 指针下的输入框；换位只在原输入框内有效。 */
function targetAt(current: DragSession, x: number, y: number): DropTarget | null {
  if (current.source.kind === "move") return current.source.target;
  const hit = document.elementFromPoint(x, y);
  for (const target of targets) {
    if (hit && target.el.contains(hit)) return target;
  }
  return null;
}

function restoreSelection(range: Range): void {
  const sel = window.getSelection();
  if (!sel || !range.startContainer.isConnected) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 收尾；`restore` 为真时（取消）把按下时的选区恢复回来。 */
function finish(restore = false): void {
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("pointerup", onUp);
  window.removeEventListener("pointercancel", onCancel);
  window.removeEventListener("keydown", onKeyDown, true);
  const current = session;
  session = null;
  if (!current) return;
  cancelAnimationFrame(current.frame);
  const host = caret.parentElement;
  caret.remove();
  host?.normalize();
  current.loupe?.remove();
  current.ghost?.remove();
  if (!current.dragging) return;
  document.body.classList.remove(DRAGGING_BODY_CLASS);
  if (restore) restoreSelection(current.selection);
}

function onMove(event: PointerEvent): void {
  const current = session;
  if (!current) return;
  if (!current.dragging) {
    const moved = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
    if (moved < DRAG_THRESHOLD_PX) return;
    current.dragging = true;
    const grab = { x: -TEXT_DRAG_PREVIEW_OFFSET_PX, y: -TEXT_DRAG_PREVIEW_OFFSET_PX };
    current.ghost = createDragGhost(
      previewChip(current.source.text),
      current.startX,
      current.startY,
      grab,
    );
    current.loupe = createTextLoupe();
    document.body.classList.add(DRAGGING_BODY_CLASS);
    window.getSelection()?.removeAllRanges();
    window.addEventListener("keydown", onKeyDown, true);
  }
  event.preventDefault();
  current.ghost?.move(event.clientX, event.clientY);
  const target = targetAt(current, event.clientX, event.clientY);
  if (target) placeDropCaret(target.el, caret, null, event.clientX, event.clientY);
  else caret.remove();
  current.over = target && caret.isConnected ? target : null;
  cancelAnimationFrame(current.frame);
  // 不在输入框上时光标已移除，update 会收起气泡。
  current.frame = requestAnimationFrame(() =>
    current.loupe?.update(current.over?.el ?? document.body, caret),
  );
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !session?.dragging) return;
  event.preventDefault();
  event.stopPropagation();
  suppressClick = true;
  finish(true);
}

/** 松手：插入光标还在某个输入框里就落地，否则（无效区域）算取消。 */
function onUp(): void {
  const current = session;
  if (!current?.dragging) {
    finish();
    return;
  }
  // 松手后浏览器还会补发一次 click，不能让它改掉刚落好的光标或选区。
  suppressClick = true;
  const target = current.over;
  if (!target || !caret.isConnected || !target.el.contains(caret)) {
    finish(true);
    return;
  }
  const drop = textOffsetOf(target.el, caret, 0);
  finish();
  const { source } = current;
  const changed =
    source.kind === "move"
      ? moveTextWithin(target.el, source.start, source.end, drop)
      : insertDroppedText(target.el, drop, source.text);
  if (changed) target.onMutate();
}

function onCancel(): void {
  finish(true);
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== PRIMARY_BUTTON || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (session) finish();
  suppressClick = false;
  for (const target of targets) if (target.composingRef.current) return;
  const source = sourceAt(event);
  const sel = window.getSelection();
  if (!source || !sel || sel.rangeCount === 0) return;
  session = {
    source,
    selection: sel.getRangeAt(0).cloneRange(),
    startX: event.clientX,
    startY: event.clientY,
    dragging: false,
    over: null,
    ghost: null,
    loupe: null,
    frame: 0,
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
}

/** 按下了一段可拖的选区时，浏览器原生的文字拖拽改由这里接管。 */
function onDragStart(event: DragEvent): void {
  if (session) event.preventDefault();
}

function onClickCapture(event: MouseEvent): void {
  if (!suppressClick) return;
  suppressClick = false;
  event.preventDefault();
  event.stopPropagation();
}

function attach(): void {
  document.addEventListener("pointerdown", onPointerDown);
  document.addEventListener("dragstart", onDragStart, true);
  document.addEventListener("click", onClickCapture, true);
}

function detach(): void {
  finish();
  document.removeEventListener("pointerdown", onPointerDown);
  document.removeEventListener("dragstart", onDragStart, true);
  document.removeEventListener("click", onClickCapture, true);
}

export const TEXT_DRAG_PREVIEW_ATTR = PREVIEW_ATTR;

export function useTextSelectionDrag(
  editableRef: React.RefObject<HTMLElement | null>,
  composingRef: React.MutableRefObject<boolean>,
  onMoved: () => void,
  disabled = false,
) {
  useEffect(() => {
    const el = editableRef.current;
    if (!el || disabled) return undefined;
    const target: DropTarget = { el, composingRef, onMutate: onMoved };
    if (targets.size === 0) attach();
    targets.add(target);
    const onInput = (event: Event) => restoreSelectionAfterUndo(el, event);
    el.addEventListener("input", onInput);
    return () => {
      el.removeEventListener("input", onInput);
      if (
        session?.over === target ||
        (session?.source.kind === "move" && session.source.target === target)
      ) {
        finish();
      }
      targets.delete(target);
      if (targets.size === 0) detach();
    };
  }, [editableRef, composingRef, disabled, onMoved]);
}
