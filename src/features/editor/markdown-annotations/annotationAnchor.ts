import { ANCHOR_CONTEXT_CHARS } from "./constants";

export interface TextAnchor {
  quote: string;
  prefix: string;
  suffix: string;
}

interface TextIndex {
  text: string;
  nodes: Text[];
  /** nodes[i] 在 text 里的起始偏移。 */
  starts: number[];
}

/** 把 root 下所有文本节点拼成一个字符串，并记下每个节点的起点，用于偏移 ↔ DOM 位置互换。 */
export function buildTextIndex(root: Node): TextIndex {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    nodes.push(textNode);
    starts.push(text.length);
    text += textNode.data;
  }
  return { text, nodes, starts };
}

function offsetOf(index: TextIndex, container: Node, offset: number): number | null {
  if (container.nodeType === Node.TEXT_NODE) {
    const i = index.nodes.indexOf(container as Text);
    return i < 0 ? null : index.starts[i] + offset;
  }
  // 选区端点落在元素上时，offset 是子节点序号：取该子节点之前的全部文本长度。
  const probe = document.createRange();
  probe.setStart(index.nodes[0] ?? container, 0);
  try {
    probe.setEnd(container, offset);
  } catch {
    return null;
  }
  return probe.toString().length;
}

function positionOf(index: TextIndex, offset: number, preferNext: boolean) {
  for (let i = 0; i < index.nodes.length; i += 1) {
    const start = index.starts[i];
    const end = start + index.nodes[i].data.length;
    const inside = preferNext ? offset >= start && offset < end : offset > start && offset <= end;
    if (inside) return { node: index.nodes[i], offset: offset - start };
  }
  return null;
}

/** 由用户选区生成锚点；选区不在 root 内或为空白时返回 null。 */
export function anchorFromRange(root: Node, range: Range): TextAnchor | null {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const index = buildTextIndex(root);
  const start = offsetOf(index, range.startContainer, range.startOffset);
  const end = offsetOf(index, range.endContainer, range.endOffset);
  if (start === null || end === null || end <= start) return null;
  const quote = index.text.slice(start, end);
  if (!quote.trim()) return null;
  return {
    quote,
    prefix: index.text.slice(Math.max(0, start - ANCHOR_CONTEXT_CHARS), start),
    suffix: index.text.slice(end, end + ANCHOR_CONTEXT_CHARS),
  };
}

function sharedSuffixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1;
  return n;
}

function sharedPrefixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n;
}

/** 在全文里找出 quote 的位置；出现多次时选前后文最吻合的那一处。 */
export function locateQuote(text: string, anchor: TextAnchor): number | null {
  let best: number | null = null;
  let bestScore = -1;
  for (let at = text.indexOf(anchor.quote); at >= 0; at = text.indexOf(anchor.quote, at + 1)) {
    const before = text.slice(Math.max(0, at - anchor.prefix.length), at);
    const after = text.slice(
      at + anchor.quote.length,
      at + anchor.quote.length + anchor.suffix.length,
    );
    const score =
      sharedSuffixLength(before, anchor.prefix) + sharedPrefixLength(after, anchor.suffix);
    if (score > bestScore) {
      best = at;
      bestScore = score;
    }
  }
  return best;
}

/** 把锚点还原成 DOM Range；原文已被改掉时返回 null。 */
export function rangeFromAnchor(root: Node, anchor: TextAnchor, index = buildTextIndex(root)) {
  const start = locateQuote(index.text, anchor);
  if (start === null) return null;
  const from = positionOf(index, start, true);
  const to = positionOf(index, start + anchor.quote.length, false);
  if (!from || !to) return null;
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range;
}

/** 指针是否落在 range 的任一行框内。 */
export function rangeContainsPoint(range: Range, x: number, y: number): boolean {
  return Array.from(range.getClientRects()).some(
    (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
  );
}
