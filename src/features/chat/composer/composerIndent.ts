/**
 * 编辑区的 Tab / Shift+Tab 缩进。
 *
 * 编辑区里的换行有三种形态：文本里的 `\n`、`<br>`、浏览器回车生成的 `<div>`/`<p>` 块；
 * chip 是不可编辑的原子节点。这里把它们统一成「行首位置」列表，再逐行插入 / 删除缩进。
 * 优先走 `execCommand`，让改动进浏览器撤销栈（Ctrl+Z 可撤）；不可用时（测试环境）直接改 DOM。
 */
import { INDENT_UNIT, OUTDENT_SPACE_COUNT } from "./constants";

interface Point {
  node: Node;
  offset: number;
}

const ATOMIC_SELECTOR = '[contenteditable="false"]';
const BLOCK_TAGS = new Set(["DIV", "P"]);

function isAtomic(node: Node): boolean {
  return node instanceof HTMLElement && node.matches(ATOMIC_SELECTOR);
}

function indexOf(node: Node): number {
  return Array.prototype.indexOf.call(node.parentNode?.childNodes ?? [], node);
}

/** 块或编辑区末尾的 `<br>` 只是撑起空行的占位，后面没有新的一行。 */
function isPlaceholderBreak(br: Element): boolean {
  return br.nextSibling === null;
}

/** 按文档顺序列出所有行首；同一视觉行不会出现两次。 */
export function lineStarts(el: HTMLElement): Point[] {
  const starts: Point[] = [{ node: el, offset: 0 }];
  let contentSinceStart = false;
  const push = (point: Point) => {
    if (!contentSinceStart) starts[starts.length - 1] = point;
    else starts.push(point);
    contentSinceStart = false;
  };
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const data = (node as Text).data;
      for (let i = 0; i < data.length; i += 1) {
        if (data[i] === "\n") push({ node, offset: i + 1 });
        else contentSinceStart = true;
      }
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (isAtomic(node)) {
      contentSinceStart = true;
      return;
    }
    if (node.tagName === "BR") {
      if (!isPlaceholderBreak(node))
        push({ node: node.parentNode as Node, offset: indexOf(node) + 1 });
      else contentSinceStart = true;
      return;
    }
    if (node !== el && BLOCK_TAGS.has(node.tagName)) push({ node, offset: 0 });
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  for (const child of Array.from(el.childNodes)) walk(child);
  return starts;
}

function compare(a: Point, b: Point): number {
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  return range.comparePoint(b.node, b.offset) * -1;
}

/** 选区涉及的各行行首；选区恰好停在下一行行首时不算那一行。 */
export function selectedLineStarts(el: HTMLElement, range: Range): Point[] {
  const start = { node: range.startContainer, offset: range.startOffset };
  const end = { node: range.endContainer, offset: range.endOffset };
  const all = lineStarts(el);
  let first = 0;
  all.forEach((point, i) => {
    if (compare(point, start) <= 0) first = i;
  });
  return all.filter(
    (point, i) => i === first || (i > first && compare(point, end) < 0 && !range.collapsed),
  );
}

/** 行首之后第一个字符所在的文本位置（跨过空的元素边界）；行首是 chip 时返回 null。 */
function textAfter(point: Point): { text: Text; offset: number } | null {
  let { node, offset } = point;
  for (;;) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (offset < (node as Text).data.length) return { text: node as Text, offset };
      const next = node.nextSibling;
      if (!next) return null;
      node = next;
      offset = 0;
      continue;
    }
    const child = node.childNodes[offset];
    if (!child || isAtomic(child) || (child instanceof HTMLElement && child.tagName === "BR")) {
      return null;
    }
    node = child;
    offset = 0;
  }
}

function runCommand(range: Range, command: "insertText" | "delete", text?: string): boolean {
  const sel = window.getSelection();
  if (!sel || typeof document.execCommand !== "function") return false;
  sel.removeAllRanges();
  sel.addRange(range);
  try {
    return document.execCommand(command, false, text);
  } catch {
    return false;
  }
}

function insertAt(point: Point, text: string) {
  const range = document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  if (runCommand(range, "insertText", text)) return;
  if (point.node.nodeType === Node.TEXT_NODE) (point.node as Text).insertData(point.offset, text);
  else range.insertNode(document.createTextNode(text));
}

/** 去掉一级缩进：一个制表符，或至多 `OUTDENT_SPACE_COUNT` 个空格。返回去掉的字符数。 */
function outdentAt(point: Point): number {
  const at = textAfter(point);
  if (!at) return 0;
  const rest = at.text.data.slice(at.offset);
  const count = rest.startsWith(INDENT_UNIT)
    ? INDENT_UNIT.length
    : (rest.match(new RegExp(`^ {1,${OUTDENT_SPACE_COUNT}}`))?.[0].length ?? 0);
  if (count === 0) return 0;
  const range = document.createRange();
  range.setStart(at.text, at.offset);
  range.setEnd(at.text, at.offset + count);
  if (!runCommand(range, "delete")) at.text.deleteData(at.offset, count);
  return count;
}

/**
 * 处理一次 Tab / Shift+Tab：无选区时在光标处插入缩进（Shift+Tab 作用于当前行），
 * 有选区时逐行处理并保持选区。返回是否改动了内容。
 */
export function applyIndent(el: HTMLElement, outdent: boolean): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const original = sel.getRangeAt(0);
  if (!el.contains(original.startContainer) || !el.contains(original.endContainer)) return false;
  if (original.collapsed && !outdent) {
    insertAt({ node: original.startContainer, offset: original.startOffset }, INDENT_UNIT);
    return true;
  }
  // Range 是活的：后面的增删会自动挪动它的边界，最后用它恢复选区。
  const keep = original.cloneRange();
  let changed = false;
  for (const point of selectedLineStarts(el, original).reverse()) {
    if (outdent) changed = outdentAt(point) > 0 || changed;
    else {
      insertAt(point, INDENT_UNIT);
      changed = true;
    }
  }
  sel.removeAllRanges();
  sel.addRange(keep);
  return changed;
}
