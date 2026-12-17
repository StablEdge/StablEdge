import { SOURCE_PROBE_CHARS } from "./constants";

/** 源文件里的一段行范围（行号从 1 开始，含首尾），以及这几行的原文。 */
export interface SourceLines {
  startLine: number;
  endLine: number;
  text: string;
}

/** 只有格式、渲染后没有文字的行：代码围栏、分隔线、表格对齐行。 */
const NON_TEXT_LINE_RE = /^\s*(?:(?:`{3,}|~{3,}).*|(?:[-*_]\s*){3,}|[\s|:-]*-[\s|:-]*)$/;
const HTML_TAG_RE = /<[^>]+>/g;
const IMAGE_RE = /!\[([^\]]*)\]\([^)]*\)/g;
const LINK_RE = /\[([^\]]*)\]\([^)]*\)/g;
const BLOCK_PREFIX_RE = /^\s*(?:#{1,6}\s+|>\s?)+/;
const LIST_PREFIX_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const ESCAPE_RE = /\\([\\`*_{}[\]()#+\-.!|])/g;
/** 两边都去掉的强调 / 表格符号：渲染文字里偶尔也会有，同样去掉才能对上。 */
const INLINE_SYMBOL_RE = /[*_~`|]/g;
const WHITESPACE_RE = /\s+/g;

/**
 * 渲染文字与源文件都用这套规则压平，才好互相查找。空白全部去掉：DOM 文字里相邻段落
 * 之间没有分隔符，源文件里却隔着换行，只有都不计空白才对得上。
 */
export function flattenText(text: string): string {
  return text.replace(INLINE_SYMBOL_RE, "").replace(WHITESPACE_RE, "");
}

/** 一行 Markdown 源码 → 渲染后大致能看到的文字。 */
export function plainMarkdownLine(line: string): string {
  if (NON_TEXT_LINE_RE.test(line)) return "";
  const text = line
    .replace(HTML_TAG_RE, "")
    .replace(IMAGE_RE, "$1")
    .replace(LINK_RE, "$1")
    .replace(BLOCK_PREFIX_RE, "")
    .replace(LIST_PREFIX_RE, "")
    .replace(ESCAPE_RE, "$1");
  return flattenText(text);
}

interface FlatSource {
  text: string;
  /** 每行在 text 里的起点。 */
  starts: number[];
}

function flattenSource(lines: readonly string[]): FlatSource {
  let text = "";
  const starts: number[] = [];
  for (const line of lines) {
    const plain = plainMarkdownLine(line);
    starts.push(text.length);
    text += plain;
  }
  return { text, starts };
}

/** 偏移落在哪一行（返回 0 起的行序号）。 */
function lineAt(starts: readonly number[], offset: number): number {
  let line = 0;
  for (let i = 0; i < starts.length && starts[i] <= offset; i += 1) {
    // 空行与下一行起点相同，取最后一个不越过偏移的起点。
    line = i;
  }
  return line;
}

function nthIndexOf(haystack: string, needle: string, n: number): number {
  let index = -1;
  let last = -1;
  for (let i = 0; i <= n; i += 1) {
    index = haystack.indexOf(needle, index + 1);
    if (index < 0) return last;
    last = index;
  }
  return index;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let i = haystack.indexOf(needle); i >= 0; i = haystack.indexOf(needle, i + 1)) count += 1;
  return count;
}

/**
 * 把预览里选中的文字对回源文件的行范围。
 * `before` 是选区之前的全部渲染文字，用来在同一句话出现多次时挑出第几处。
 * 找不到时返回 null，调用方退回纯文字引用。
 */
export function locateSourceLines(
  source: string,
  selected: string,
  before: string,
): SourceLines | null {
  const flat = flattenText(selected);
  if (!flat) return null;
  const lines = source.split(/\r?\n/);
  const { text, starts } = flattenSource(lines);
  const head = flat.slice(0, SOURCE_PROBE_CHARS).trim();
  const tail = flat.slice(-SOURCE_PROBE_CHARS).trim();
  const occurrence = countOccurrences(flattenText(before), head);
  const headAt = nthIndexOf(text, head, occurrence);
  if (headAt < 0) return null;
  const tailFrom = Math.max(headAt, headAt + flat.length - tail.length - SOURCE_PROBE_CHARS);
  let tailAt = text.indexOf(tail, tailFrom);
  if (tailAt < 0) tailAt = text.indexOf(tail, headAt);
  const startIndex = lineAt(starts, headAt);
  const endIndex = tailAt < 0 ? startIndex : lineAt(starts, tailAt + tail.length - 1);
  return {
    startLine: startIndex + 1,
    endLine: endIndex + 1,
    text: lines.slice(startIndex, endIndex + 1).join("\n"),
  };
}
