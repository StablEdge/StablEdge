/**
 * 源码行号反查：把预览 iframe 里点中的元素映射回生成预览所用源文本的行号范围。
 *
 * srcdoc 由 `htmlInline.ts` 生成（DOMParser 解析 → link 一对一换成 style → outerHTML 重序列化），
 * 元素树与源文件同构但行号失真；所以这里用 parse5（带源码位置）重新解析**源文本**，再按
 * 「元素子节点序号路径」逐级对齐。parse5 只在首次调用时 `await import`，不进首屏包。
 *
 * - 隐式节点（没写出来的 html/head/body/tbody）没有位置：取最近有位置的祖先，`approx=true`；
 *   祖先也全是隐式时，退到后代覆盖的行范围。
 * - 省略结束标签的元素：结束行取最后一个后代（文本按最后一个非空白字符）的结束位置。
 * - 校验 tag / id / class，不一致时按 id、再按文本片段在 parse5 树上搜，找到标 `approx=true`。
 * - 行号按源文本偏移自行计算（`\r\n`、`\r`、`\n` 都算一次换行），CRLF 与 LF 结果一致；
 *   BOM 不含换行，按原样交给 parse5（与 DOMParser 的建树一致），不会让行号偏移。
 */
import type { DefaultTreeAdapterTypes } from "parse5";
import {
  HTML_INJECTED_NODE_ATTR,
  SOURCE_LOCATE_MAX_CHARS,
  SOURCE_LOCATE_REPLACED_TAGS,
} from "./constants";

type P5Node = DefaultTreeAdapterTypes.Node;
type P5Element = DefaultTreeAdapterTypes.Element;

/** 用于校验路径命中是否可信的元素特征（取自预览 DOM）。 */
export interface SourceLocateHint {
  tag: string;
  id?: string;
  classes?: readonly string[];
  textSnippet?: string;
}

/** 行号从 1 开始，含首尾；`approx` 表示不是按路径精确命中的结果。 */
export interface SourceRange {
  startLine: number;
  endLine: number;
  approx: boolean;
}

interface ParsedSource {
  source: string;
  root: P5Element | null;
  lineStarts: number[];
}

/** 单条缓存：同一份源文本只解析一次。 */
let cached: ParsedSource | null = null;

const WHITESPACE_RUN = /\s+/g;
const TRAILING_WHITESPACE = /\s*$/;
const CLASS_SEPARATOR = /\s+/;
const LF = 10;
const CR = 13;

function isElement(node: P5Node): node is P5Element {
  return "tagName" in node;
}

function elementChildren(el: P5Element): P5Element[] {
  return el.childNodes.filter(isElement);
}

function attr(el: P5Element, name: string): string | undefined {
  return el.attrs.find((a) => a.name === name)?.value;
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    if (code === CR && source.charCodeAt(i + 1) === LF) i += 1;
    if (code === LF || code === CR) starts.push(i + 1);
  }
  return starts;
}

/** 偏移所在行（1 起）。 */
function lineAt(lineStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

async function parseSource(source: string): Promise<ParsedSource> {
  if (cached && cached.source === source) return cached;
  const { parse } = await import("parse5");
  // srcdoc iframe 的 sandbox 不含 allow-scripts（HTML_PREVIEW_SANDBOX），htmlInline 用的 DOMParser
  // 也不启用脚本：noscript 内容都按普通元素建树，这里保持一致。
  const doc = parse(source, { sourceCodeLocationInfo: true, scriptingEnabled: false });
  const root = doc.childNodes.find(isElement) ?? null;
  cached = { source, root, lineStarts: buildLineStarts(source) };
  return cached;
}

/** 元素自身结束的最后一个字符偏移；没有位置返回 null。 */
function lastOffset(node: P5Node): number | null {
  if (!isElement(node)) {
    const loc = node.sourceCodeLocation;
    if (!loc || node.nodeName !== "#text") return null;
    const text = (node as DefaultTreeAdapterTypes.TextNode).value;
    const kept = text.replace(TRAILING_WHITESPACE, "").length;
    return kept === 0 ? null : loc.startOffset + kept - 1;
  }
  const loc = node.sourceCodeLocation;
  if (loc?.endTag) return loc.endOffset - 1;
  let last = loc?.startTag ? loc.startTag.endOffset - 1 : null;
  for (const child of node.childNodes) {
    const childLast = lastOffset(child);
    if (childLast !== null && (last === null || childLast > last)) last = childLast;
  }
  return last;
}

/** 后代里最早的起始偏移（给全隐式祖先链兜底用）。 */
function firstOffset(el: P5Element): number | null {
  if (el.sourceCodeLocation) return el.sourceCodeLocation.startOffset;
  for (const child of el.childNodes) {
    const off = isElement(child)
      ? firstOffset(child)
      : (child.sourceCodeLocation?.startOffset ?? null);
    if (off !== null) return off;
  }
  return null;
}

function rangeOf(parsed: ParsedSource, el: P5Element, approx: boolean): SourceRange | null {
  const loc = el.sourceCodeLocation;
  if (loc) {
    const end = lastOffset(el) ?? loc.startOffset;
    return {
      startLine: lineAt(parsed.lineStarts, loc.startOffset),
      endLine: lineAt(parsed.lineStarts, end),
      approx,
    };
  }
  // 隐式节点：最近有位置的祖先。
  for (let up = el.parentNode; up && isElement(up); up = up.parentNode) {
    if (up.sourceCodeLocation) return rangeOf(parsed, up, true);
  }
  // 祖先链全是隐式（片段文件的 html/body）：用后代覆盖的范围。
  const start = firstOffset(el);
  const end = lastOffset(el);
  if (start === null || end === null) return null;
  return {
    startLine: lineAt(parsed.lineStarts, start),
    endLine: lineAt(parsed.lineStarts, end),
    approx: true,
  };
}

function tagMatches(el: P5Element, hintTag: string): boolean {
  const want = hintTag.toLowerCase();
  const have = el.tagName.toLowerCase();
  if (want === have) return true;
  const replaced = SOURCE_LOCATE_REPLACED_TAGS[want];
  if (!replaced || replaced.tag !== have) return false;
  return (attr(el, "rel") ?? "").toLowerCase().split(CLASS_SEPARATOR).includes(replaced.rel);
}

function classesMatch(el: P5Element, classes: readonly string[]): boolean {
  const have = new Set((attr(el, "class") ?? "").split(CLASS_SEPARATOR).filter(Boolean));
  const want = new Set(classes.filter(Boolean));
  if (have.size !== want.size) return false;
  for (const name of want) if (!have.has(name)) return false;
  return true;
}

function verify(el: P5Element, hint: SourceLocateHint): boolean {
  if (!tagMatches(el, hint.tag)) return false;
  if (hint.id !== undefined && (attr(el, "id") ?? "") !== hint.id) return false;
  if (hint.classes !== undefined && !classesMatch(el, hint.classes)) return false;
  return true;
}

function walkPath(root: P5Element, path: readonly number[]): P5Element | null {
  let node = root;
  for (const index of path) {
    const next = elementChildren(node)[index];
    if (!next) return null;
    node = next;
  }
  return node;
}

function collectText(el: P5Element): string {
  let out = "";
  for (const child of el.childNodes) {
    if (isElement(child)) out += collectText(child);
    else if (child.nodeName === "#text") out += (child as DefaultTreeAdapterTypes.TextNode).value;
  }
  return out;
}

function normalize(text: string): string {
  return text.replace(WHITESPACE_RUN, " ").trim();
}

/** 文档顺序找第一个满足条件的元素。 */
function findElement(root: P5Element, test: (el: P5Element) => boolean): P5Element | null {
  const stack: P5Element[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (test(el)) return el;
    const kids = elementChildren(el);
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
  }
  return null;
}

/** 降级搜索：先按 id，再按「同标签 + 文本片段」。 */
function searchFallback(root: P5Element, hint: SourceLocateHint): P5Element | null {
  if (hint.id) {
    const byId = findElement(root, (el) => attr(el, "id") === hint.id);
    if (byId) return byId;
  }
  const snippet = normalize(hint.textSnippet ?? "");
  if (!snippet) return null;
  const test = (el: P5Element) =>
    tagMatches(el, hint.tag) && normalize(collectText(el)).includes(snippet);
  // 先序遍历先碰到外层同名容器；往下走到最内层仍满足条件的那个。
  let found = findElement(root, test);
  while (found) {
    const deeper: P5Element | undefined = elementChildren(found)
      .map((child) => findElement(child, test))
      .find((el): el is P5Element => el !== null);
    if (!deeper) break;
    found = deeper;
  }
  return found;
}

/**
 * 按元素序号路径把预览元素反查回源文本行号。
 * @param source 生成当前预览所用的源文本（编辑器缓冲区）。
 * @param path `elementPath` 算出的路径，从 documentElement 开始，只计元素节点。
 * @param hint 预览元素的 tag / id / class / 文本片段，用于校验与降级搜索。
 */
export async function locateSourceRange(
  source: string,
  path: readonly number[],
  hint: SourceLocateHint,
): Promise<SourceRange | null> {
  if (source.length > SOURCE_LOCATE_MAX_CHARS) return null;
  const parsed = await parseSource(source);
  if (!parsed.root) return null;
  const hit = walkPath(parsed.root, path);
  if (hit && verify(hit, hint)) return rangeOf(parsed, hit, false);
  const found = searchFallback(parsed.root, hint);
  return found ? rangeOf(parsed, found, true) : null;
}

function isInjected(el: Element): boolean {
  return el.hasAttribute(HTML_INJECTED_NODE_ATTR);
}

/**
 * 浏览器 DOM 里元素相对 documentElement 的元素子节点序号路径；预览管线注入的节点
 * （带 {@link HTML_INJECTED_NODE_ATTR}）不计序号。传入的元素本身在注入节点里时，
 * 返回最近的非注入祖先的路径。
 */
export function elementPath(el: Element): number[] {
  let target: Element | null = el;
  for (let up: Element | null = el; up; up = up.parentElement) {
    if (isInjected(up)) target = up.parentElement;
  }
  const path: number[] = [];
  for (let node = target; node && node.parentElement; node = node.parentElement) {
    let index = 0;
    for (const sibling of node.parentElement.children) {
      if (sibling === node) break;
      if (!isInjected(sibling)) index += 1;
    }
    path.push(index);
  }
  return path.reverse();
}
