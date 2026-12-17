/** contentEditable 光标工具：判断行首 / 行尾、按光标拆分内容、聚焦到指定位置。 */
import { domToInlineMarkdown } from "./inlineDom";

function selectionRangeIn(el: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return el.contains(range.startContainer) ? range : null;
}

function textBefore(el: HTMLElement, range: Range): string {
  const probe = document.createRange();
  probe.selectNodeContents(el);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString();
}

function textAfter(el: HTMLElement, range: Range): string {
  const probe = document.createRange();
  probe.selectNodeContents(el);
  probe.setStart(range.endContainer, range.endOffset);
  return probe.toString();
}

export function isCaretAtStart(el: HTMLElement): boolean {
  const range = selectionRangeIn(el);
  return Boolean(range?.collapsed) && textBefore(el, range as Range).length === 0;
}

export function isCaretAtEnd(el: HTMLElement): boolean {
  const range = selectionRangeIn(el);
  return Boolean(range?.collapsed) && textAfter(el, range as Range).length === 0;
}

function fragmentMarkdown(fragment: DocumentFragment): string {
  const holder = document.createElement("div");
  holder.appendChild(fragment);
  return domToInlineMarkdown(holder);
}

/** 以光标（或选区）为界，返回前后两段的行内 Markdown；选中的内容丢弃，与常见编辑器一致。 */
export function splitAtCaret(el: HTMLElement): { before: string; after: string } | null {
  const range = selectionRangeIn(el);
  if (!range) return null;
  const head = document.createRange();
  head.selectNodeContents(el);
  head.setEnd(range.startContainer, range.startOffset);
  const tail = document.createRange();
  tail.selectNodeContents(el);
  tail.setStart(range.endContainer, range.endOffset);
  return {
    before: fragmentMarkdown(head.cloneContents()),
    after: fragmentMarkdown(tail.cloneContents()),
  };
}

export function placeCaret(el: HTMLElement, at: "start" | "end"): void {
  el.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(at === "start");
  selection.removeAllRanges();
  selection.addRange(range);
}

/** 当前选区（限定在某个元素内）的快照，打开链接对话框等会丢失焦点的操作前保存。 */
export function saveSelection(el: HTMLElement): Range | null {
  const range = selectionRangeIn(el);
  return range ? range.cloneRange() : null;
}

export function restoreSelection(el: HTMLElement, range: Range | null): void {
  el.focus();
  if (!range) return;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/**
 * 用一个行内元素包住当前选区（行内代码、链接）。选区跨出块时不处理；
 * 选区为空时，有 `fallbackText` 就以它为内容插入，否则不处理。
 */
export function wrapSelection(el: HTMLElement, wrapper: HTMLElement, fallbackText = ""): boolean {
  const range = selectionRangeIn(el);
  if (!range || !el.contains(range.endContainer)) return false;
  const selected = range.toString();
  if (!selected && !fallbackText) return false;
  wrapper.textContent = selected || fallbackText;
  range.deleteContents();
  range.insertNode(wrapper);
  const selection = window.getSelection();
  const after = document.createRange();
  after.setStartAfter(wrapper);
  after.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(after);
  return true;
}
