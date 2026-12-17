/**
 * 查找用的文本处理（纯函数）：大小写折叠、子串定位，以及把 segment 原文投影成「渲染后大致可见的文字」。
 *
 * 计数按 segment 原文算（未挂载的轮次也要计入），高亮按 DOM 文字算；两边都走这里的
 * 折叠与定位，Markdown 语法符号先剥掉，让两边的第 k 处命中尽量对得上。
 */
import { splitLeadingQuoteBlock } from "../../components/Chat/messageText";

/**
 * 逐个 UTF-16 码元折叠大小写，长度保持不变：DOM 命中要按偏移量映射回文本节点，
 * `toLowerCase()` 对个别字符（如 İ）会改变长度，偏移就错位了。中文没有大小写，原样保留。
 */
export function foldCase(text: string): string {
  let out = "";
  for (const ch of text) {
    const lower = ch.toLowerCase();
    out += lower.length === ch.length ? lower : ch;
  }
  return out;
}

/** 关键词规范化：去首尾空白再折叠；空串表示不查找。 */
export function normalizeNeedle(query: string): string {
  return foldCase(query.trim());
}

/** 已折叠的文本里所有不重叠命中的起点。中文没有词边界，按子串匹配。 */
export function findAllOffsets(foldedHay: string, needle: string): number[] {
  if (!needle) return [];
  const offsets: number[] = [];
  let from = 0;
  while (from <= foldedHay.length - needle.length) {
    const index = foldedHay.indexOf(needle, from);
    if (index < 0) break;
    offsets.push(index);
    from = index + needle.length;
  }
  return offsets;
}

const FENCE_LINE_RE = /^[ \t]*(?:```|~~~)[^\n]*$/gm;
const IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g;
const LINK_RE = /\[([^\]]*)\]\([^)]*\)/g;
const AUTOLINK_RE = /<((?:https?|mailto):[^>\s]+)>/g;
const INLINE_CODE_RE = /`+([^`\n]+?)`+/g;
const STRONG_RE = /(\*{1,3}|_{2,3}|~~)(?=\S)([^\n]*?\S)\1/g;
const HEADING_RE = /^[ \t]*#{1,6}[ \t]+/gm;
const QUOTE_RE = /^[ \t]*(?:>[ \t]?)+/gm;
const LIST_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm;
const TABLE_RULE_RE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm;
const HR_RE = /^[ \t]*(?:[-*_][ \t]*){3,}$/gm;

/**
 * Markdown 原文 → 近似的可见文字：去掉围栏行、图片、链接地址、强调 / 行内代码符号、
 * 标题 / 引用 / 列表前缀与表格分隔行。不追求与渲染逐字一致（裸网址渲染成站点名等
 * 情形由 DOM 侧兜底），只保证常见语法不产生假命中或漏命中。
 */
export function markdownToSearchText(markdown: string): string {
  return markdown
    .replace(FENCE_LINE_RE, "")
    .replace(IMAGE_RE, "")
    .replace(LINK_RE, "$1")
    .replace(AUTOLINK_RE, "$1")
    .replace(INLINE_CODE_RE, "$1")
    .replace(STRONG_RE, "$2")
    .replace(HEADING_RE, "")
    .replace(QUOTE_RE, "")
    .replace(LIST_RE, "")
    .replace(TABLE_RULE_RE, "")
    .replace(HR_RE, "");
}

/** 用户气泡：开头的引用块与正文分开显示，标记本身不可见。 */
export function userTextToSearchText(text: string): string {
  const { quote, rest } = splitLeadingQuoteBlock(text);
  return quote ? `${quote}\n${rest}` : rest;
}
