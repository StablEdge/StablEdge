/**
 * 重锚目标判定与现场保存：哪些元素需要重锚，以及 blur 前后要还原的选区和滚动位置。
 */
import { IME_EDITABLE_ATTR_VALUES, IME_TEXT_INPUT_TYPES } from "./constants";

/** 文本输入框、文本域（含 Monaco 的隐藏输入区）、contenteditable（含 ProseMirror / CodeMirror）。 */
export function isReanchorTarget(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    return IME_TEXT_INPUT_TYPES.has(el.type) && !el.readOnly && !el.disabled;
  }
  if (el.isContentEditable === true) return true;
  const attr = el.getAttribute("contenteditable");
  return attr !== null && IME_EDITABLE_ATTR_VALUES.has(attr.toLowerCase());
}

interface ScrollMark {
  el: HTMLElement;
  top: number;
  left: number;
}

type CaretMark =
  | { kind: "text-field"; start: number | null; end: number | null; direction: string | null }
  | { kind: "range"; range: Range }
  | { kind: "none" };

/** blur 之前的现场：光标 / 选区与各级祖先的滚动位置。 */
export interface EditingSnapshot {
  caret: CaretMark;
  scrolls: ScrollMark[];
}

function isTextField(el: HTMLElement): el is HTMLInputElement | HTMLTextAreaElement {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

function saveCaret(el: HTMLElement, win: Window): CaretMark {
  if (isTextField(el)) {
    return {
      kind: "text-field",
      start: el.selectionStart,
      end: el.selectionEnd,
      direction: el.selectionDirection,
    };
  }
  const sel = win.getSelection();
  // clone：原 Range 会随 blur 后的选区变化被改写。
  if (sel && sel.rangeCount > 0) return { kind: "range", range: sel.getRangeAt(0).cloneRange() };
  return { kind: "none" };
}

function saveScrolls(el: HTMLElement): ScrollMark[] {
  const marks: ScrollMark[] = [];
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.scrollTop !== 0 || node.scrollLeft !== 0) {
      marks.push({ el: node, top: node.scrollTop, left: node.scrollLeft });
    }
  }
  return marks;
}

export function snapshotEditing(el: HTMLElement, win: Window): EditingSnapshot {
  return { caret: saveCaret(el, win), scrolls: saveScrolls(el) };
}

function restoreCaret(el: HTMLElement, caret: CaretMark, win: Window): void {
  if (caret.kind === "text-field" && isTextField(el)) {
    if (caret.start === null || caret.end === null) return;
    const direction = caret.direction === "backward" ? "backward" : "forward";
    el.setSelectionRange(caret.start, caret.end, direction);
    return;
  }
  if (caret.kind !== "range") return;
  const sel = win.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(caret.range);
}

export function restoreEditing(el: HTMLElement, snapshot: EditingSnapshot, win: Window): void {
  restoreCaret(el, snapshot.caret, win);
  for (const mark of snapshot.scrolls) {
    if (!mark.el.isConnected) continue;
    mark.el.scrollTop = mark.top;
    mark.el.scrollLeft = mark.left;
  }
}
