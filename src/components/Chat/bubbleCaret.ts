/**
 * 点击用户气泡进入编辑时，把光标落到编辑框里与点击处对应的行 / 列。
 *
 * 气泡与编辑框都是 `whitespace-pre-wrap` 的原文，按逻辑行（`\n`）对齐即可；
 * 列号在跨 chip 时只是近似（两边 chip 的文本不同），行号是准确的。
 */
import { splitLeadingQuoteBlock } from "./messageText";

export interface LineColumn {
  line: number;
  column: number;
}

interface CaretPoint {
  node: Node;
  offset: number;
}

type CaretDocument = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

function caretFromPoint(x: number, y: number): CaretPoint | null {
  const doc = document as CaretDocument;
  if (typeof doc.caretPositionFromPoint === "function") {
    const pos = doc.caretPositionFromPoint(x, y);
    return pos ? { node: pos.offsetNode, offset: pos.offset } : null;
  }
  if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(x, y);
    return range ? { node: range.startContainer, offset: range.startOffset } : null;
  }
  return null;
}

/** 由一段前缀文本算出末尾所在的行 / 列。 */
export function lineColumnOfPrefix(prefix: string): LineColumn {
  const lastBreak = prefix.lastIndexOf("\n");
  return {
    line: prefix.split("\n").length - 1,
    column: prefix.length - lastBreak - 1,
  };
}

/**
 * 气泡正文 `root` 里点击坐标对应的行 / 列。`quoteEl` 是正文前的引用块：
 * 点在引用块里时以引用块开头计，否则从引用块之后开始计，`inQuote` 区分两者。
 */
export function lineColumnAtPoint(
  root: HTMLElement,
  x: number,
  y: number,
  quoteEl: Element | null,
): (LineColumn & { inQuote: boolean }) | null {
  const point = caretFromPoint(x, y);
  if (!point || !root.contains(point.node)) return null;
  const inQuote = Boolean(quoteEl?.contains(point.node));
  const range = document.createRange();
  if (inQuote && quoteEl) range.setStart(quoteEl, 0);
  else if (quoteEl && root.contains(quoteEl)) range.setStartAfter(quoteEl);
  else range.setStart(root, 0);
  try {
    range.setEnd(point.node, point.offset);
  } catch {
    return null;
  }
  return { ...lineColumnOfPrefix(range.toString()), inQuote };
}

const QUOTE_OPEN_MARKER = "{quote}";

/** 气泡点击处 → 编辑框里的行 / 列；编辑框是含引用 marker 的原文，需补上引用块占的行。 */
export function editCaretTargetFromClick(
  event: { currentTarget: HTMLElement; clientX: number; clientY: number },
  userText: string,
): LineColumn | null {
  if (window.getSelection()?.toString()) return null;
  const root = event.currentTarget;
  const quoteEl = root.querySelector("[data-bubble-quote]");
  const hit = lineColumnAtPoint(root, event.clientX, event.clientY, quoteEl);
  if (!hit) return null;
  const quoted = splitLeadingQuoteBlock(userText);
  if (!quoted.quote) return hit;
  if (hit.inQuote) {
    return {
      line: hit.line,
      column: hit.line === 0 ? hit.column + QUOTE_OPEN_MARKER.length : hit.column,
    };
  }
  const quoteLines = userText.slice(0, userText.length - quoted.rest.length).split("\n").length - 1;
  return { line: hit.line + quoteLines, column: hit.column };
}

/** 在编辑框 `el` 里把光标放到第 `line` 行第 `column` 列（越界时夹到行尾 / 文末）。 */
export function placeCaretAtLineColumn(el: HTMLElement, target: LineColumn): Range {
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest("[contenteditable='false']")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  let line = 0;
  let column = 0;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    last = node;
    const text = node.data;
    for (let i = 0; i < text.length; i += 1) {
      if (line === target.line && (column === target.column || text[i] === "\n")) {
        range.setStart(node, i);
        range.collapse(true);
        return range;
      }
      if (text[i] === "\n") {
        line += 1;
        column = 0;
      } else {
        column += 1;
      }
    }
  }
  if (last) range.setStart(last, last.data.length);
  else range.selectNodeContents(el);
  range.collapse(false);
  return range;
}

/**
 * 在光标所在的整行上闪一下淡色渐变，提示"定位到了这里"。高亮条挂在编辑框的父容器上
 * （不能塞进 contentEditable，否则会被序列化进消息），编辑框一滚动就移除，避免错位。
 */
export function flashCaretLine(el: HTMLElement, range: Range): void {
  const host = el.parentElement;
  const rect = range.getBoundingClientRect();
  if (!host || !rect.height) return;
  const hostBox = host.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const flash = document.createElement("div");
  flash.className = "sd-caretLineFlash";
  flash.setAttribute("aria-hidden", "true");
  flash.style.top = `${rect.top - hostBox.top}px`;
  flash.style.height = `${rect.height}px`;
  flash.style.left = `${box.left - hostBox.left}px`;
  flash.style.width = `${el.clientWidth}px`;
  const startScrollTop = el.scrollTop;
  const remove = () => {
    flash.remove();
    el.removeEventListener("scroll", onScroll);
  };
  // 定位时自己触发的那次滚动可能晚到，只在位置真的变了时才撤掉高亮。
  const onScroll = () => {
    if (Math.abs(el.scrollTop - startScrollTop) > 2) remove();
  };
  flash.addEventListener("animationend", remove);
  el.addEventListener("scroll", onScroll, { passive: true });
  host.appendChild(flash);
}

/** 让编辑框内部滚动到光标所在行（居中），不牵动外层对话滚动。 */
export function scrollCaretIntoView(el: HTMLElement, range: Range): void {
  const rect = range.getBoundingClientRect();
  if (!rect.height) return;
  const box = el.getBoundingClientRect();
  el.scrollTop += rect.top - box.top - el.clientHeight / 2 + rect.height / 2;
}
