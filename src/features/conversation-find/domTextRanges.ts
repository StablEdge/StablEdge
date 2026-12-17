/**
 * 在已渲染的消息 DOM 里找关键词的 Range：只读文本节点，不改 DOM。
 *
 * 一个关键词可能跨多个文本节点（语法高亮把代码切成 token span、行内加粗、链接），
 * 所以先把根节点下的可见文字拼成一串并记下每个文本节点的起点，命中后再映射回节点偏移。
 */
import {
  FIND_BLOCK_SELECTOR,
  FIND_BLOCK_SEPARATOR,
  FIND_SEGMENT_ATTR,
  FIND_SKIP_SELECTOR,
  REVEAL_ANCHOR_ATTR,
} from "./constants";
import { findAllOffsets, foldCase } from "./searchText";

interface TextChunk {
  node: Text;
  start: number;
}

interface TextIndex {
  text: string;
  chunks: TextChunk[];
}

const EDITABLE_SELECTOR = "[contenteditable='true']";

function shouldSkip(element: Element): boolean {
  return element.matches(FIND_SKIP_SELECTOR) || element.matches(EDITABLE_SELECTOR);
}

function buildIndex(root: Element): TextIndex {
  const index: TextIndex = { text: "", chunks: [] };
  const separate = () => {
    if (index.text && !index.text.endsWith(FIND_BLOCK_SEPARATOR)) {
      index.text += FIND_BLOCK_SEPARATOR;
    }
  };
  const walk = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const node = child as Text;
        if (!node.data) continue;
        index.chunks.push({ node, start: index.text.length });
        index.text += foldCase(node.data);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const element = child as Element;
      if (shouldSkip(element)) continue;
      const block = element.matches(FIND_BLOCK_SELECTOR);
      if (block) separate();
      walk(element);
      if (block) separate();
    }
  };
  walk(root);
  return index;
}

/** 偏移落在哪个文本节点；`atEnd` 时取「以该偏移结尾」的节点，避免 Range 终点跑到下一节点开头。 */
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

/** 根节点内关键词（已折叠）的全部 Range，按出现顺序。 */
export function findRangesInRoot(root: Element, needle: string): Range[] {
  if (!needle) return [];
  const index = buildIndex(root);
  const ranges: Range[] = [];
  for (const offset of findAllOffsets(index.text, needle)) {
    const start = locate(index.chunks, offset, false);
    const end = locate(index.chunks, offset + needle.length, true);
    if (!start || !end) continue;
    const range = document.createRange();
    range.setStart(start[0], start[1]);
    range.setEnd(end[0], end[1]);
    ranges.push(range);
  }
  return ranges;
}

/**
 * 某个 segment 的全部渲染根节点：流式时一段正文按 Markdown 行拆成多块，同名属性出现多次。
 * 提问卡、确认卡只挂定位锚点（`REVEAL_ANCHOR_ATTR`），一并算作根，跳转才找得到卡片。
 */
export function segmentRoots(scope: ParentNode, segmentId: string): HTMLElement[] {
  const selector = `[${FIND_SEGMENT_ATTR}],[${REVEAL_ANCHOR_ATTR}]`;
  return Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter(
    (element) =>
      element.getAttribute(FIND_SEGMENT_ATTR) === segmentId ||
      element.getAttribute(REVEAL_ANCHOR_ATTR) === segmentId,
  );
}

/** 包含在别的 segment 根里的根不单独计（避免同一段文字算两遍）。 */
export function outermostSegmentRoots(scope: ParentNode): HTMLElement[] {
  const all = Array.from(scope.querySelectorAll<HTMLElement>(`[${FIND_SEGMENT_ATTR}]`));
  return all.filter((element) => !element.parentElement?.closest(`[${FIND_SEGMENT_ATTR}]`));
}
