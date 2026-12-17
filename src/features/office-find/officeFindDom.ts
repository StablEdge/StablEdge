/**
 * 在已渲染的 DOM 里按 Office 查找规则找 Range：只读文本节点，不改 DOM（PPT、Word 共用）。
 *
 * 一个命中可能跨多个文本节点（多个 run），所以先把元素下的文字拼成一串并记下每个文本节点
 * 的起点，命中后再映射回节点偏移。`skip` 命中的子树（项目符号、注音字等不是正文的字）跳过。
 */
import {
  findOffsetsInPrepared,
  normalizeQuery,
  prepareHaystack,
  type OfficeFindOptions,
} from "./officeFindMatch";

interface TextChunk {
  node: Text;
  start: number;
}

export interface OfficeFindTextIndex {
  text: string;
  chunks: TextChunk[];
}

export function buildTextIndex(
  root: Node,
  skip?: (element: Element) => boolean,
): OfficeFindTextIndex {
  const index: OfficeFindTextIndex = { text: "", chunks: [] };
  const walk = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const node = child as Text;
        if (!node.data) continue;
        index.chunks.push({ node, start: index.text.length });
        index.text += node.data;
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      if (skip?.(child as Element)) continue;
      walk(child);
    }
  };
  walk(root);
  return index;
}

/** 偏移落在哪个文本节点；`atEnd` 时取「以该偏移结尾」的节点，避免终点跑到下一节点开头。 */
function locate(chunks: TextChunk[], offset: number, atEnd: boolean): [Text, number] | null {
  let lo = 0;
  let hi = chunks.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = chunks[mid].start;
    if (start < offset || (!atEnd && start === offset)) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return null;
  const chunk = chunks[found];
  const local = offset - chunk.start;
  if (local > chunk.node.data.length) return null;
  return [chunk.node, local];
}

export function rangeFromIndex(
  index: OfficeFindTextIndex,
  offset: number,
  length: number,
): Range | null {
  const start = locate(index.chunks, offset, false);
  const end = locate(index.chunks, offset + length, true);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start[0], start[1]);
  range.setEnd(end[0], end[1]);
  return range;
}

/** 元素内全部命中的 Range，按出现顺序。 */
export function findRangesInElement(
  root: Node,
  query: string,
  options: OfficeFindOptions,
  skip?: (element: Element) => boolean,
): Range[] {
  const needle = normalizeQuery(query, options);
  if (!needle) return [];
  const index = buildTextIndex(root, skip);
  const hay = prepareHaystack(index.text, options);
  return findOffsetsInPrepared(hay, needle, options.wholeWord).flatMap((offset) => {
    const range = rangeFromIndex(index, offset, needle.length);
    return range ? [range] : [];
  });
}

export interface ParagraphMatchRef {
  paragraphKey: string;
  ordinalInParagraph: number;
}

/**
 * 按段落定位命中：每个有命中的段落在 DOM 里重扫一次（打字还没提交时 DOM 比模型新，以 DOM 为准），
 * 段内全部命中都高亮，当前命中按段内序号取（DOM 里少了就取最后一个）。
 */
export function resolveParagraphRanges<T extends ParagraphMatchRef>(
  refs: readonly T[],
  current: T | null,
  locate: (paragraphKey: string) => Element | null,
  query: string,
  options: OfficeFindOptions,
  skip?: (element: Element) => boolean,
): { matches: Range[]; current: Range | null } {
  const byParagraph = new Map<string, Range[]>();
  const matches: Range[] = [];
  let currentRange: Range | null = null;
  for (const ref of refs) {
    let ranges = byParagraph.get(ref.paragraphKey);
    if (!ranges) {
      const element = locate(ref.paragraphKey);
      ranges = element ? findRangesInElement(element, query, options, skip) : [];
      byParagraph.set(ref.paragraphKey, ranges);
      matches.push(...ranges);
    }
    if (ref === current && ranges.length > 0) {
      currentRange = ranges[Math.min(ref.ordinalInParagraph, ranges.length - 1)];
    }
  }
  return { matches, current: currentRange };
}

/** 不可编辑的装饰（项目符号等）和读屏隐藏的内容不算正文。 */
export function skipDecorations(element: Element): boolean {
  return (
    element.getAttribute("contenteditable") === "false" ||
    element.getAttribute("aria-hidden") === "true"
  );
}
