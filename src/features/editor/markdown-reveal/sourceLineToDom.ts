import { flattenText, plainMarkdownLine } from "../markdown-annotations/sourceLines";
import {
  REVEAL_IMAGE_OFFSET,
  REVEAL_IMAGE_TAG,
  REVEAL_PROBE_CHARS,
  REVEAL_SKIP_SELECTOR,
} from "./constants";

const LINE_BREAK_RE = /\r?\n/;

/** 源码总行数；对不上 DOM 时按行号比例滚动用。 */
export function sourceLineCount(body: string): number {
  return body.split(LINE_BREAK_RE).length;
}

/**
 * 渲染后正文的扁平索引：与源码同一套规则（{@link flattenText}）去掉空白和强调 / 表格符号，
 * 每个留下的字符都记着它在 DOM 里的位置。图片没有文本节点，用 alt 顶上（源码侧也留 alt）。
 */
export interface FlatDomIndex {
  text: string;
  /** 第 i 个字符所在的文本节点；来自图片 alt 的字符记的是 `<img>` 元素本身。 */
  nodes: Node[];
  /** 第 i 个字符在文本节点里的偏移；来自图片的字符为 {@link REVEAL_IMAGE_OFFSET}。 */
  offsets: number[];
}

function isElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE;
}

export function buildFlatDomIndex(root: Element): FlatDomIndex {
  const index: FlatDomIndex = { text: "", nodes: [], offsets: [] };
  const push = (chars: string, node: Node, offsetAt: (i: number) => number) => {
    for (let i = 0; i < chars.length; i += 1) {
      const kept = flattenText(chars[i]);
      if (!kept) continue;
      index.text += kept;
      index.nodes.push(node);
      index.offsets.push(offsetAt(i));
    }
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) =>
      isElement(node) && node.matches(REVEAL_SKIP_SELECTOR)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) push((node as Text).data, node, (i) => i);
    else if (isElement(node) && node.tagName === REVEAL_IMAGE_TAG) {
      push(node.getAttribute("alt") ?? "", node, () => REVEAL_IMAGE_OFFSET);
    }
  }
  return index;
}

interface FlatLines {
  text: string;
  /** 每行压平后的文字；空串表示渲染后没有文字（空行、围栏、分隔线、表格对齐行）。 */
  plains: string[];
  /** 每行在 text 里的起点。 */
  starts: number[];
}

function flattenLines(lines: readonly string[]): FlatLines {
  const flat: FlatLines = { text: "", plains: [], starts: [] };
  for (const line of lines) {
    const plain = plainMarkdownLine(line);
    flat.plains.push(plain);
    flat.starts.push(flat.text.length);
    flat.text += plain;
  }
  return flat;
}

/** 目标行渲染后没有文字时，先向下、再向上找最近的有字行。 */
function nearestTextLine(plains: readonly string[], index: number): number | null {
  for (let i = index; i < plains.length; i += 1) if (plains[i]) return i;
  for (let i = index - 1; i >= 0; i -= 1) if (plains[i]) return i;
  return null;
}

/** [from, to] 里最后一个有字的行；from 本身有字，所以总能找到。 */
function lastTextLine(plains: readonly string[], from: number, to: number): number {
  for (let i = Math.max(from, to); i > from; i -= 1) if (plains[i]) return i;
  return from;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let i = haystack.indexOf(needle); i >= 0; i = haystack.indexOf(needle, i + 1)) count += 1;
  return count;
}

/** 第 n 处（0 起）；不足 n + 1 处时取最后一处，全文没有时返回 -1。 */
function nthIndexOf(haystack: string, needle: string, n: number): number {
  let last = -1;
  let at = haystack.indexOf(needle);
  for (let i = 0; at >= 0; i += 1) {
    if (i === n) return at;
    last = at;
    at = haystack.indexOf(needle, at + 1);
  }
  return last;
}

/** 匹配段的终点：整段原样对上最好；对不上时用结尾片段在后文里找，再不行只标探针那几个字。 */
function matchEnd(domText: string, at: number, span: string, probe: string): number {
  if (domText.startsWith(span, at)) return at + span.length;
  const tail = span.slice(-REVEAL_PROBE_CHARS);
  const expected = at + Math.max(0, span.length - tail.length - REVEAL_PROBE_CHARS);
  let tailAt = domText.indexOf(tail, expected);
  if (tailAt < 0) tailAt = domText.indexOf(tail, at);
  return tailAt < 0 ? at + probe.length : tailAt + tail.length;
}

function rangeBetween(index: FlatDomIndex, from: number, to: number): Range {
  const range = document.createRange();
  const startNode = index.nodes[from];
  const startOffset = index.offsets[from];
  if (startOffset === REVEAL_IMAGE_OFFSET) range.setStartBefore(startNode);
  else range.setStart(startNode, startOffset);
  const last = to - 1;
  const endOffset = index.offsets[last];
  if (endOffset === REVEAL_IMAGE_OFFSET) range.setEndAfter(index.nodes[last]);
  else range.setEnd(index.nodes[last], endOffset + 1);
  return range;
}

/**
 * 源码行范围（1 起，含首尾）→ 渲染后正文里对应文字的 Range；对不上时返回 null，调用方按比例兜底。
 *
 * 做法与 `locateSourceLines`（DOM → 源码）对称：目标行压平后取开头一段作探针，数它在目标行之前
 * 的源码里出现过几次（n），再到 DOM 扁平索引里取第 n 处，同一句话出现多次也能挑对。
 */
export function sourceLineToRange(
  body: string,
  startLine: number,
  endLine: number,
  root: Element,
): Range | null {
  const lines = body.split(LINE_BREAK_RE);
  const flat = flattenLines(lines);
  const lastIndex = lines.length - 1;
  const startIndex = Math.min(Math.max(startLine - 1, 0), lastIndex);
  const probeIndex = nearestTextLine(flat.plains, startIndex);
  if (probeIndex === null) return null;
  const probe = flat.plains[probeIndex].slice(0, REVEAL_PROBE_CHARS);
  const occurrence = countOccurrences(flat.text.slice(0, flat.starts[probeIndex]), probe);

  const dom = buildFlatDomIndex(root);
  const at = nthIndexOf(dom.text, probe, occurrence);
  if (at < 0) return null;

  const endIndex = lastTextLine(flat.plains, probeIndex, Math.min(endLine - 1, lastIndex));
  const span = flat.text.slice(
    flat.starts[probeIndex],
    flat.starts[endIndex] + flat.plains[endIndex].length,
  );
  const end = Math.min(matchEnd(dom.text, at, span, probe), dom.text.length);
  return rangeBetween(dom, at, end);
}
