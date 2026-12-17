/** chip 光标边界相关单测共用的 DOM 夹具：建编辑区 / chip、放光标、把结构画成字符串便于断言。 */
import type React from "react";
import { CHIP_CARET_ANCHOR } from "./constants";

/** 结构串里锚点画成这个字符。 */
export const ANCHOR_MARK = "^";
const CHIP_LABEL = "C";

export function editable(...children: (Node | string)[]): HTMLDivElement {
  const el = document.createElement("div");
  el.setAttribute("contenteditable", "true");
  el.append(...children);
  document.body.append(el);
  return el;
}

/** 与真实 chip 同构：不可编辑的外壳，里面有标签文字和关闭按钮。 */
export function chip(attrs: Record<string, string> = {}): HTMLSpanElement {
  const node = document.createElement("span");
  node.setAttribute("contenteditable", "false");
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  const label = document.createElement("span");
  label.textContent = CHIP_LABEL;
  node.append(label);
  return node;
}

export function br(): HTMLBRElement {
  return document.createElement("br");
}

export function block(tag: string, ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

export function caretAt(node: Node, offset: number): void {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

export function caret(): [Node, number] {
  const range = window.getSelection()!.getRangeAt(0);
  return [range.startContainer, range.startOffset];
}

/** chip 画成 `[C]`，`<br>` 原样，块级行画成 `<div>…</div>`，锚点画成 {@link ANCHOR_MARK}。 */
export function shape(node: Node): string {
  return Array.from(node.childNodes)
    .map((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        return (child as Text).data.split(CHIP_CARET_ANCHOR).join(ANCHOR_MARK);
      }
      const el = child as HTMLElement;
      if (el.getAttribute("contenteditable") === "false") return `[${CHIP_LABEL}]`;
      if (el.tagName === "BR") return "<br>";
      const tag = el.tagName.toLowerCase();
      return `<${tag}>${shape(el)}</${tag}>`;
    })
    .join("");
}

/** 去掉锚点后的结构：用户看到的样子。 */
export function plain(node: Node): string {
  return shape(node).split(ANCHOR_MARK).join("");
}

/** 浏览器默认动作的替身：在光标处插字，光标落到插入内容之后。 */
export function browserInsertAtCaret(text: string): void {
  const [node, offset] = caret();
  if (node.nodeType !== Node.TEXT_NODE) throw new Error("caret is not inside a text node");
  (node as Text).insertData(offset, text);
  caretAt(node, offset + text.length);
}

export interface FakeKey {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
}

/** `handleChipBoundaryKey` 只读这几个字段。 */
export function fakeKeyEvent({ key, shiftKey = false, ctrlKey = false }: FakeKey) {
  const event = {
    key,
    shiftKey,
    ctrlKey,
    altKey: false,
    metaKey: false,
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event as typeof event & React.KeyboardEvent<HTMLElement>;
}
