/**
 * chip 边界上的按键，所有 chip 共用（规则的另一半见 `chipBoundary`）：
 *
 * - 紧挨 chip 按 Backspace（chip 在前）/ Delete（chip 在后）：整块删掉 chip，光标锚点视为不存在；
 *   文件 chip 同时从附件里移除。
 * - chip 所在行的行首按 Backspace、或 chip 上一行（含空行）行尾按 Delete：只删两行之间的那个换行，
 *   chip 原样上移。Chromium 原生处理这两种情况会把光标挪进 chip 内部（下一次按键就删掉 chip），
 *   或者删到上一行的字。
 * - 编辑区开头的空行、下一行以 chip 开头时按 Backspace：删掉这一空行。
 * - 左右方向键先越过锚点：锚点看不见，不该为它多按一次。
 *
 * 组字中的按键由调用方先排除（`isComposingKey`）。
 */
import type React from "react";
import { FILE_ATTR } from "../../../components/Chat/chatInput/serializeEditable";
import { CHIP_CARET_ANCHOR, COMPOSER_LINE_BREAK } from "./constants";
import { isBoundaryChip, normalizeChipBoundaries, snapCaretToChipBoundary } from "./chipBoundary";
import { anchorRun, isBlankText, isLineBreakElement, isTextNode } from "./composerLines";

const BACKSPACE_KEY = "Backspace";
const DELETE_KEY = "Delete";
const ARROW_LEFT_KEY = "ArrowLeft";
const ARROW_RIGHT_KEY = "ArrowRight";
/** 文本里 `\n` 换行之外的 `<br>` 换行没有字符下标。 */
const ELEMENT_BREAK_INDEX = -1;

type Dir = 1 | -1;
type Item =
  | { kind: "chip"; chip: HTMLElement }
  | { kind: "break"; node: Node; index: number }
  | { kind: "edge" }
  | { kind: "other" };

const OTHER: Item = { kind: "other" };
const EDGE: Item = { kind: "edge" };

export interface ChipKeyHandlers {
  /** 内容被改动后同步。 */
  onMutate: () => void;
  /** 删掉的是文件 chip：从附件状态里移除这一项。 */
  onRemoveFile?: (fileId: string) => void;
}

function indexOf(node: Node): number {
  return node.parentNode ? Array.prototype.indexOf.call(node.parentNode.childNodes, node) : -1;
}

function charItem(text: Text, from: number, dir: Dir): Item | null {
  for (let i = dir === 1 ? from : from - 1; i >= 0 && i < text.length; i += dir) {
    const ch = text.data[i];
    if (ch === CHIP_CARET_ANCHOR) continue;
    return ch === COMPOSER_LINE_BREAK ? { kind: "break", node: text, index: i } : OTHER;
  }
  return null;
}

function nodeItem(root: HTMLElement, node: ChildNode, dir: Dir): Item | null {
  if (isTextNode(node)) return charItem(node, dir === 1 ? 0 : node.length, dir);
  if (isBoundaryChip(root, node)) return { kind: "chip", chip: node };
  if (isLineBreakElement(node)) return { kind: "break", node, index: ELEMENT_BREAK_INDEX };
  return OTHER;
}

/** 从 (node, offset) 往 `dir` 方向第一个看得见的东西（越过锚点与空文本）。 */
function itemFrom(root: HTMLElement, node: Node, offset: number, dir: Dir): Item {
  let container = node;
  let index = offset;
  if (isTextNode(container)) {
    const found = charItem(container, offset, dir);
    if (found) return found;
    const parent = container.parentNode;
    if (!parent) return OTHER;
    index = indexOf(container) + (dir === 1 ? 1 : 0);
    container = parent;
  }
  const children = container.childNodes;
  for (let i = dir === 1 ? index : index - 1; i >= 0 && i < children.length; i += dir) {
    const found = nodeItem(root, children[i], dir);
    if (found) return found;
  }
  return container === root ? EDGE : OTHER;
}

/** 换行之后（往前看时为之前）紧挨着的是不是 chip。 */
function chipBeyond(root: HTMLElement, item: Item): boolean {
  if (item.kind !== "break") return false;
  const next =
    item.index === ELEMENT_BREAK_INDEX
      ? itemFrom(root, item.node.parentNode ?? root, indexOf(item.node) + 1, 1)
      : itemFrom(root, item.node, item.index + 1, 1);
  return next.kind === "chip";
}

function collapseTo(node: Node, offset: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 光标放到 parent 第 index 个子节点处：优先落进两侧的文本节点。 */
function caretAtJoint(parent: Node, index: number): void {
  const before = parent.childNodes[index - 1];
  const after = parent.childNodes[index];
  if (isTextNode(before)) collapseTo(before, before.length);
  else if (isTextNode(after)) collapseTo(after, 0);
  else collapseTo(parent, index);
}

function removeBreak(item: Item, moveCaret: boolean): void {
  if (item.kind !== "break") return;
  if (item.index !== ELEMENT_BREAK_INDEX && isTextNode(item.node)) {
    item.node.deleteData(item.index, 1);
    if (moveCaret) collapseTo(item.node, item.index);
    return;
  }
  const parent = item.node.parentNode;
  const index = indexOf(item.node);
  (item.node as ChildNode).remove();
  if (moveCaret && parent) caretAtJoint(parent, index);
}

function removeChip(chip: HTMLElement, handlers: ChipKeyHandlers): void {
  // 这个 chip 的锚点随它一起删掉，剩下的交给 normalize 按新位置补。
  for (const side of [chip.previousSibling, chip.nextSibling]) {
    if (isBlankText(side)) side.remove();
  }
  const parent = chip.parentNode;
  const index = indexOf(chip);
  const fileId = chip.getAttribute(FILE_ATTR);
  chip.remove();
  if (parent) caretAtJoint(parent, index);
  if (fileId) handlers.onRemoveFile?.(fileId);
}

/** 这次按键要做的编辑；不归这里管时为 null（交给浏览器）。 */
function planEdit(
  root: HTMLElement,
  key: string,
  node: Node,
  offset: number,
  handlers: ChipKeyHandlers,
): (() => void) | null {
  const before = itemFrom(root, node, offset, -1);
  const after = itemFrom(root, node, offset, 1);
  if (key === BACKSPACE_KEY) {
    if (before.kind === "chip") return () => removeChip(before.chip, handlers);
    if (before.kind === "break" && after.kind === "chip") return () => removeBreak(before, true);
    if (before.kind === "edge" && chipBeyond(root, after)) return () => removeBreak(after, false);
    return null;
  }
  if (after.kind === "chip") return () => removeChip(after.chip, handlers);
  if (chipBeyond(root, after)) return () => removeBreak(after, false);
  return null;
}

function skipAnchors(key: string, node: Node, offset: number): void {
  if (!isTextNode(node)) return;
  const dir: Dir = key === ARROW_RIGHT_KEY ? 1 : -1;
  const run = anchorRun(node, offset, dir);
  if (run > 0) collapseTo(node, offset + run * dir);
}

/**
 * 处理一次按键里与 chip 边界有关的部分；接管（已 preventDefault）时返回 true。
 * 方向键只先越过锚点，移动本身仍交给浏览器，返回 false。
 */
export function handleChipBoundaryKey(
  root: HTMLElement,
  event: React.KeyboardEvent<HTMLElement>,
  handlers: ChipKeyHandlers,
): boolean {
  const { key } = event;
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return false;
  const arrow = key === ARROW_LEFT_KEY || key === ARROW_RIGHT_KEY;
  if (!arrow && key !== BACKSPACE_KEY && key !== DELETE_KEY) return false;
  if (arrow && event.shiftKey) return false;
  snapCaretToChipBoundary(root);
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const { startContainer, startOffset } = sel.getRangeAt(0);
  if (!root.contains(startContainer)) return false;
  if (arrow) {
    skipAnchors(key, startContainer, startOffset);
    return false;
  }
  const edit = planEdit(root, key, startContainer, startOffset, handlers);
  if (!edit) return false;
  event.preventDefault();
  edit();
  normalizeChipBoundaries(root);
  handlers.onMutate();
  return true;
}
