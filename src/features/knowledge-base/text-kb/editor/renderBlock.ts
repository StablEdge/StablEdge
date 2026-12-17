/** 把编辑过的块重新生成为 Markdown 原文（未编辑的块由调用方直接使用 `source`）。 */
import type { CodeBlock, DocBlock, ListBlock } from "./blockTypes";
import {
  CODE_FENCE_CHAR,
  DEFAULT_BULLET_MARKER,
  DEFAULT_ORDERED_MARKER,
  HEADING_MARK,
  LIST_CONTENT_GAP,
  MIN_CODE_FENCE_LENGTH,
  ORDERED_LINE_ESCAPE_RE,
  PARAGRAPH_LINE_ESCAPE_RE,
} from "./editorConstants";
import { toSingleLine } from "./inlineMarkdown";

const LF = "\n";
const ORDERED_MARKER_RE = /^\d/;

/** 去掉行首空白，并转义会被当成块语法的行首写法（`# `、`- `、`1. `、`>` 等）。 */
export function escapeLineStart(line: string): string {
  const trimmed = line.replace(/^[ \t]+/, "");
  const ordered = ORDERED_LINE_ESCAPE_RE.exec(trimmed);
  if (ordered) return `${ordered[1]}\\${trimmed.slice(ordered[1].length)}`;
  return PARAGRAPH_LINE_ESCAPE_RE.test(trimmed) ? `\\${trimmed}` : trimmed;
}

function renderLines(text: string, eol: string, continuationIndent: string): string[] {
  return text
    .split(LF)
    .map((line, index) => (index === 0 ? "" : continuationIndent) + escapeLineStart(line))
    .map((line, index, all) => (index < all.length - 1 ? line + eol : line));
}

function listMarker(block: ListBlock): string {
  const isOrderedMarker = ORDERED_MARKER_RE.test(block.marker);
  if (block.marker && isOrderedMarker === block.ordered) return block.marker;
  return block.ordered ? DEFAULT_ORDERED_MARKER : DEFAULT_BULLET_MARKER;
}

function renderList(block: ListBlock, eol: string): string {
  const marker = listMarker(block);
  const prefix = " ".repeat(block.indent) + marker + " ".repeat(LIST_CONTENT_GAP);
  if (!block.text.trim()) return prefix.trimEnd();
  const continuation = " ".repeat(prefix.length);
  return prefix + renderLines(block.text, eol, continuation).join("");
}

function longestRun(text: string, ch: string): number {
  let longest = 0;
  let current = 0;
  for (const c of text) {
    current = c === ch ? current + 1 : 0;
    longest = Math.max(longest, current);
  }
  return longest;
}

function renderCode(block: CodeBlock, eol: string): string {
  const fenceLength = Math.max(MIN_CODE_FENCE_LENGTH, longestRun(block.code, CODE_FENCE_CHAR) + 1);
  const fence = CODE_FENCE_CHAR.repeat(fenceLength);
  const lang = block.lang.replace(/[`\s]/g, "");
  const body = block.code ? block.code.split(LF).join(eol) + eol : "";
  return `${fence}${lang}${eol}${body}${fence}`;
}

export function renderBlock(block: DocBlock, eol: string): string {
  switch (block.kind) {
    case "heading": {
      const text = toSingleLine(block.text);
      const mark = HEADING_MARK.repeat(block.level);
      return text ? `${mark} ${escapeHeadingText(text)}` : mark;
    }
    case "paragraph":
      return renderLines(block.text, eol, "").join("");
    case "list":
      return renderList(block, eol);
    case "code":
      return renderCode(block, eol);
    case "raw":
      return block.source;
  }
}

/** 标题末尾的 `#` 会被当成闭合序列吃掉，转义最后一个。 */
function escapeHeadingText(text: string): string {
  return text.replace(/(^|\s)(#+)$/, (_m, space: string, hashes: string) => {
    return `${space}${hashes.slice(0, -1)}\\#`;
  });
}
