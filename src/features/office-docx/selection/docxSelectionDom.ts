/**
 * 选区端点与页面 DOM 之间的换算。偏移口径与 readEditableText 一致（最终版文字）：
 * 编号、删除字、段落标记、锚定对象、注音不占偏移；tab 占位和非排版换行各占 1。
 * 跨页段落在两页各渲染一份完整副本，同一端点在每份副本里都能还原。
 */
import { HEADER_FOOTER_LAYER_SELECTOR } from "../ui/docxHeaderFooterLayer";
import {
  DOCX_ANCHOR_SELECTOR,
  DOCX_PAGE_SELECTOR,
  DOCX_PARAGRAPH_SELECTOR,
  DOCX_SELECTION_EDGE_INSET_PX,
  DOCX_SNAP_BIAS,
  type DocxSnapBias,
} from "./docxSelectionConstants";
import type { DocxBlockKey, DocxPoint } from "./docxSelectionTypes";

interface IndexEntry {
  /** 文字节点，或占 1 个字符的元素（tab 占位、换行）。 */
  node: Node;
  start: number;
  length: number;
}

function isSkipped(el: HTMLElement): boolean {
  const data = el.dataset;
  return (
    data.docxNumbering !== undefined ||
    data.docxDeleted !== undefined ||
    data.docxReviewMark !== undefined ||
    data.docxAnchor !== undefined ||
    data.docxRubyText !== undefined ||
    (el.tagName === "BR" && data.docxLineBreak !== undefined)
  );
}

function isAtom(el: HTMLElement): boolean {
  return el.dataset.docxTab !== undefined || el.tagName === "BR";
}

/** 段落的最终版文字索引（文档顺序）。 */
export function finalTextIndex(paragraph: HTMLElement): IndexEntry[] {
  const entries: IndexEntry[] = [];
  let offset = 0;
  const walk = (parent: Node) => {
    parent.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const length = node.textContent?.length ?? 0;
        entries.push({ node, start: offset, length });
        offset += length;
      } else if (node instanceof HTMLElement && !isSkipped(node)) {
        if (isAtom(node)) {
          entries.push({ node, start: offset, length: 1 });
          offset += 1;
        } else walk(node);
      }
    });
  };
  walk(paragraph);
  return entries;
}

/** 正文顶层段落：在页面流里，不在页眉页脚、文本框里（排除隐藏的测量流）。 */
export function isBodyParagraph(el: Element): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    el.matches(DOCX_PARAGRAPH_SELECTOR) &&
    el.closest(DOCX_PAGE_SELECTOR) !== null &&
    el.closest(HEADER_FOOTER_LAYER_SELECTOR) === null &&
    el.parentElement?.closest(DOCX_ANCHOR_SELECTOR) == null
  );
}

export function bodyParagraphs(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll(DOCX_PARAGRAPH_SELECTOR)).filter(isBodyParagraph);
}

export function paragraphCopies(root: ParentNode, key: DocxBlockKey): HTMLElement[] {
  return bodyParagraphs(root).filter((el) => el.dataset.docxBlockId === key);
}

/** 一次扫完：key → 各份副本（文档顺序）。全选长文档时逐段查会是平方级。 */
export function paragraphCopyMap(root: ParentNode): Map<DocxBlockKey, HTMLElement[]> {
  const map = new Map<DocxBlockKey, HTMLElement[]>();
  for (const el of bodyParagraphs(root)) {
    const key = el.dataset.docxBlockId ?? "";
    const list = map.get(key);
    if (list) list.push(el);
    else map.set(key, [el]);
  }
  return map;
}

/** 纸面上画着这段、但它不是正文顶层段落（页眉页脚、单元格、文本框里）。set() 据此报 OUTSIDE_BODY。 */
export function isRenderedOutsideBody(root: ParentNode, key: DocxBlockKey): boolean {
  const escaped = CSS.escape(key);
  const found = Array.from(
    root.querySelectorAll(`[data-docx-block-id="${escaped}"], [data-docx-para-id="${escaped}"]`),
  );
  return found.length > 0 && !found.some(isBodyParagraph);
}

export function bodyParagraphOf(node: Node | null): HTMLElement | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  const paragraph = el?.closest(DOCX_PARAGRAPH_SELECTOR) ?? null;
  return paragraph && isBodyParagraph(paragraph) ? paragraph : null;
}

function keyOf(paragraph: HTMLElement): DocxBlockKey {
  return paragraph.dataset.docxBlockId ?? "";
}

/** 落在不占偏移的内容（删除字、编号等）里时，退到那段内容前面。 */
function outsideSkipped(paragraph: HTMLElement, node: Node, offset: number): [Node, number] {
  let current: Node | null = node;
  let boundary: [Node, number] = [node, offset];
  while (current && current !== paragraph) {
    const parent: Node | null = current.parentNode;
    if (current instanceof HTMLElement && isSkipped(current) && parent) {
      boundary = [parent, Array.prototype.indexOf.call(parent.childNodes, current) as number];
    }
    current = parent;
  }
  return boundary;
}

/** DOM 位置 → 端点；不在正文顶层段落里返回 null。 */
export function pointFromDom(node: Node, offset: number): DocxPoint | null {
  const paragraph = bodyParagraphOf(node);
  if (!paragraph) return null;
  const [at, atOffset] = outsideSkipped(paragraph, node, offset);
  const probe = document.createRange();
  probe.setStart(at, atOffset);
  let total = 0;
  for (const entry of finalTextIndex(paragraph)) {
    if (entry.node === at) {
      total += Math.min(atOffset, entry.length);
      break;
    }
    // 条目整个在端点之前才计入（条目后面那个边界不晚于端点）。
    const afterEntry = document.createRange();
    afterEntry.setStartAfter(entry.node);
    if (afterEntry.compareBoundaryPoints(Range.START_TO_START, probe) > 0) break;
    total += entry.length;
  }
  return { paragraphId: keyOf(paragraph), offset: total };
}

/** 端点 → 某份段落副本里的 DOM 位置。preferAfter：正好落在原子元素边界时取它后面。 */
export function domBoundary(
  paragraph: HTMLElement,
  offset: number,
  preferAfter: boolean,
): [Node, number] {
  const entries = finalTextIndex(paragraph);
  for (const entry of entries) {
    const end = entry.start + entry.length;
    if (offset > end || (offset === end && preferAfter && entry !== entries[entries.length - 1])) {
      continue;
    }
    if (entry.node.nodeType === Node.TEXT_NODE) return [entry.node, offset - entry.start];
    const parent = entry.node.parentNode!;
    const index = Array.prototype.indexOf.call(parent.childNodes, entry.node) as number;
    return [parent, offset === entry.start ? index : index + 1];
  }
  const last = entries[entries.length - 1];
  if (last) return domBoundary(paragraph, last.start + last.length, false);
  return [paragraph, 0];
}

export function domRangeIn(paragraph: HTMLElement, from: number, to: number): Range {
  const range = document.createRange();
  const [startNode, startOffset] = domBoundary(paragraph, from, true);
  const [endNode, endOffset] = domBoundary(paragraph, to, false);
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

interface CaretPositionLike {
  offsetNode: Node;
  offset: number;
}

export function caretAt(x: number, y: number): [Node, number] | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => CaretPositionLike | null;
  };
  const position = doc.caretPositionFromPoint?.(x, y);
  if (position) return [position.offsetNode, position.offset];
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? [range.startContainer, range.startOffset] : null;
}

function verticalDistance(rect: DOMRect, y: number): number {
  if (y < rect.top) return rect.top - y;
  if (y > rect.bottom) return y - rect.bottom;
  return 0;
}

/** 页面里离 y 最近的正文段落（落在页边、段间空白时用）。 */
function nearestParagraph(page: Element, y: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const paragraph of bodyParagraphs(page)) {
    for (const rect of Array.from(paragraph.getClientRects())) {
      const distance = verticalDistance(rect, y);
      if (distance < bestDistance) {
        best = paragraph;
        bestDistance = distance;
      }
    }
  }
  return best;
}

export function finalTextLength(paragraph: HTMLElement): number {
  return finalTextIndex(paragraph).reduce((sum, entry) => sum + entry.length, 0);
}

/**
 * 表格等非段落块：吸附到它前一段的段末或后一段的段首（范围里表格总是整张）。
 * 传进来的是正文段落本身时，按 bias 取它的段首或段末。
 */
export function snapAround(root: ParentNode, el: Element, bias: DocxSnapBias): DocxPoint | null {
  if (isBodyParagraph(el)) {
    const toEnd = bias === DOCX_SNAP_BIAS.BEFORE;
    return { paragraphId: keyOf(el), offset: toEnd ? finalTextLength(el) : 0 };
  }
  const all = bodyParagraphs(root);
  const following = all.findIndex(
    (paragraph) => (el.compareDocumentPosition(paragraph) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
  const before = following < 0 ? all[all.length - 1] : all[following - 1];
  const after = following < 0 ? undefined : all[following];
  const target = bias === DOCX_SNAP_BIAS.AFTER ? (after ?? before) : (before ?? after);
  if (!target) return null;
  return { paragraphId: keyOf(target), offset: target === before ? finalTextLength(target) : 0 };
}

/** 屏幕坐标 → 端点。页眉页脚、页面外返回 null；表格、页边按 bias 吸附到最近的正文段落。 */
export function pointFromClient(
  root: HTMLElement,
  x: number,
  y: number,
  bias: DocxSnapBias,
): DocxPoint | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !root.contains(hit) || hit.closest(HEADER_FOOTER_LAYER_SELECTOR)) return null;
  const page = hit.closest(DOCX_PAGE_SELECTOR);
  if (!page) return null;
  const caret = caretAt(x, y);
  if (caret) {
    const point = pointFromDom(caret[0], caret[1]);
    if (point) return point;
  }
  const table = hit.closest("table");
  if (table && !table.closest(DOCX_ANCHOR_SELECTOR)) return snapAround(root, table, bias);
  const paragraph = nearestParagraph(page, y);
  if (!paragraph) return null;
  const rects = Array.from(paragraph.getClientRects());
  const rect = rects.reduce((best, item) =>
    verticalDistance(item, y) < verticalDistance(best, y) ? item : best,
  );
  const inset = DOCX_SELECTION_EDGE_INSET_PX;
  const inside = caretAt(
    Math.min(Math.max(x, rect.left + inset), rect.right - inset),
    Math.min(Math.max(y, rect.top + inset), rect.bottom - inset),
  );
  const point = inside ? pointFromDom(inside[0], inside[1]) : null;
  return point ?? snapAround(root, paragraph, bias);
}
