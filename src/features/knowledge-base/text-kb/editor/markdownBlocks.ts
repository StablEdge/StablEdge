/**
 * Markdown ⇄ 分块模型。只识别方案 3.2 第一期开放的元素（标题、段落、列表、围栏代码），
 * 其余语法整块记为 `raw`，原样保留。解析不追求完整 CommonMark：拿不准语义的写法
 * 一律归为 `raw`，宁可只读也不在写回时改变含义。
 */
import type { BlockDocument, DocBlock, ListBlock } from "./blockTypes";
import {
  ATX_HEADING_RE,
  BLANK_LINE_RE,
  FENCE_OPEN_RE,
  INDENTED_CODE_MIN_SPACES,
  LIST_ITEM_RE,
  RAW_BLOCK_START_RE,
  SETEXT_UNDERLINE_RE,
  THEMATIC_BREAK_RE,
} from "./editorConstants";
import { renderBlock } from "./renderBlock";

interface Line {
  body: string;
  eol: string;
}

const LINE_RE = /[^\n]*\n|[^\n]+$/g;
const CRLF = "\r\n";
const LF = "\n";
/** GFM 表格的分隔行，如 `| --- | :-: |`。 */
const TABLE_DELIMITER_RE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/;

let blockSeq = 0;
export function createBlockId(): string {
  blockSeq += 1;
  return `kb-block-${blockSeq}`;
}

function splitLines(text: string): Line[] {
  return (text.match(LINE_RE) ?? []).map((raw) => {
    if (raw.endsWith(CRLF)) return { body: raw.slice(0, -CRLF.length), eol: CRLF };
    if (raw.endsWith(LF)) return { body: raw.slice(0, -LF.length), eol: LF };
    return { body: raw, eol: "" };
  });
}

function isBlank(line: Line | undefined): boolean {
  return line !== undefined && BLANK_LINE_RE.test(line.body);
}

function leadingSpaces(body: string): number {
  return body.length - body.trimStart().length;
}

function isThematicBreak(body: string): boolean {
  return THEMATIC_BREAK_RE.test(body);
}

/**
 * 会结束当前段落 / 列表项、另起一个块的行。缩进 ≥ 4 的行在 CommonMark 里是续行，
 * 不能拆开，否则写回时补的空行会把它变成缩进代码块。
 * 段落里只有 `1.` / `1)` 和非空的无序项能打断段落（CommonMark 5.2）。
 */
function startsBlock(body: string, inParagraph: boolean): boolean {
  const item = LIST_ITEM_RE.exec(body);
  if (item && !isThematicBreak(body)) {
    if (!inParagraph) return true;
    const ordered = /\d/.test(item[2]);
    const hasText = (item[3] ?? "").trim().length > 0;
    if (hasText && (!ordered || /^1[.)]$/.test(item[2]))) return true;
  }
  if (leadingSpaces(body) >= INDENTED_CODE_MIN_SPACES) return false;
  return ATX_HEADING_RE.test(body) || FENCE_OPEN_RE.test(body) || RAW_BLOCK_START_RE.test(body);
}

function joinSource(lines: Line[], from: number, to: number): string {
  let source = "";
  for (let i = from; i < to; i += 1) source += lines[i].body + (i < to - 1 ? lines[i].eol : "");
  return source;
}

function parseFence(lines: Line[], start: number): { end: number; block: DocBlock } | null {
  const open = FENCE_OPEN_RE.exec(lines[start].body);
  if (!open) return null;
  const [, indent, fence, info] = open;
  const fenceChar = fence[0];
  const closeRe = new RegExp(`^ {0,3}${fenceChar === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);
  let close = start + 1;
  while (close < lines.length && !closeRe.test(lines[close].body)) close += 1;
  const end = close + 1;
  const source = joinSource(lines, start, Math.min(end, lines.length));
  const base = { id: createBlockId(), source, after: "", edited: false };
  // 缩进围栏或缺少闭合围栏时，正文的缩进 / 结束位置语义不确定，整块保留。
  if (indent.length > 0 || close >= lines.length || (fenceChar === "`" && info.includes("`"))) {
    return { end: Math.min(end, lines.length), block: { ...base, kind: "raw" } };
  }
  const code = lines
    .slice(start + 1, close)
    .map((line) => line.body)
    .join(LF);
  return { end, block: { ...base, kind: "code", lang: info.trim(), code } };
}

function parseList(lines: Line[], start: number, prev: DocBlock | undefined) {
  const body = lines[start].body;
  const match = LIST_ITEM_RE.exec(body);
  if (!match || isThematicBreak(body)) return null;
  const [, indent, marker, first = ""] = match;
  // 不在列表里时，缩进 ≥ 4 的行是缩进代码块而不是列表项。
  if (indent.length >= INDENTED_CODE_MIN_SPACES && prev?.kind !== "list") return null;
  const contentOffset = indent.length + marker.length + 1;
  const textLines = [first];
  let end = start + 1;
  let raw = lines[start].body.includes("\t");
  while (end < lines.length && !isBlank(lines[end]) && !startsBlock(lines[end].body, false)) {
    const extra = leadingSpaces(lines[end].body) - contentOffset;
    if (extra >= INDENTED_CODE_MIN_SPACES || lines[end].body.includes("\t")) raw = true;
    textLines.push(lines[end].body.trimStart());
    end += 1;
  }
  // 子项缩进越过父项内容起点太多时含义（缩进代码等）拿不准，整项保留。
  if (
    prev?.kind === "list" &&
    indent.length > prev.indent + prev.marker.length + INDENTED_CODE_MIN_SPACES
  ) {
    raw = true;
  }
  const base = { id: createBlockId(), source: joinSource(lines, start, end), after: "" };
  const block: DocBlock = raw
    ? { ...base, kind: "raw", edited: false }
    : {
        ...base,
        kind: "list",
        edited: false,
        ordered: /\d/.test(marker),
        indent: indent.length,
        marker,
        text: textLines.join(LF),
      };
  return { end, block };
}

function parseParagraph(lines: Line[], start: number, prev: DocBlock | undefined) {
  let end = start + 1;
  let raw = RAW_BLOCK_START_RE.test(lines[start].body);
  if (TABLE_DELIMITER_RE.test(lines[end]?.body ?? "")) raw = true;
  while (end < lines.length && !isBlank(lines[end])) {
    if (!raw && startsBlock(lines[end].body, true)) break;
    if (SETEXT_UNDERLINE_RE.test(lines[end].body)) raw = true;
    end += 1;
  }
  // 列表后缩进的段落属于上一个列表项，写回成顶层段落会改变结构。
  if (prev?.kind === "list" && leadingSpaces(lines[start].body) > 0) raw = true;
  const source = joinSource(lines, start, end);
  const base = { id: createBlockId(), source, after: "", edited: false };
  const block: DocBlock = raw
    ? { ...base, kind: "raw" }
    : {
        ...base,
        kind: "paragraph",
        text: lines
          .slice(start, end)
          .map((line) => line.body.trimStart())
          .join(LF),
      };
  return { end, block };
}

function parseHeading(lines: Line[], start: number) {
  const match = ATX_HEADING_RE.exec(lines[start].body);
  if (!match) return null;
  const block: DocBlock = {
    id: createBlockId(),
    kind: "heading",
    source: lines[start].body,
    after: "",
    edited: false,
    level: match[1].length,
    text: (match[2] ?? "").trim(),
  };
  return { end: start + 1, block };
}

export function parseMarkdownBlocks(markdown: string): BlockDocument {
  const lines = splitLines(markdown);
  const eol = markdown.includes(CRLF) ? CRLF : LF;
  let index = 0;
  let leading = "";
  while (isBlank(lines[index])) {
    leading += lines[index].body + lines[index].eol;
    index += 1;
  }
  const blocks: DocBlock[] = [];
  while (index < lines.length) {
    const prev = blocks.at(-1);
    const parsed =
      parseFence(lines, index) ??
      parseHeading(lines, index) ??
      parseList(lines, index, prev) ??
      parseParagraph(lines, index, prev);
    let after = lines[parsed.end - 1].eol;
    index = parsed.end;
    while (isBlank(lines[index])) {
      after += lines[index].body + lines[index].eol;
      index += 1;
    }
    blocks.push({ ...parsed.block, after });
  }
  return { leading, blocks, eol };
}

function eolCount(text: string): number {
  return text.split(LF).length - 1;
}

function isTightPair(block: DocBlock, next: DocBlock): boolean {
  if (block.kind !== "list" || next.kind !== "list") return false;
  const nested = (next as ListBlock).indent > block.indent;
  return nested || block.ordered === next.ordered;
}

/** 改动过的块与邻块之间的分隔：同一列表内紧凑，其余至少一个空行，避免被误并成一块。 */
function separatorBetween(block: DocBlock, next: DocBlock, eol: string): string {
  if (isTightPair(block, next)) return eolCount(block.after) >= 2 ? block.after : eol;
  return eolCount(block.after) >= 2 ? block.after : eol + eol;
}

export function serializeMarkdownBlocks(doc: BlockDocument): string {
  let out = doc.leading;
  doc.blocks.forEach((block, index) => {
    out += block.edited ? renderBlock(block, doc.eol) : block.source;
    const next = doc.blocks[index + 1];
    out +=
      next && (block.edited || next.edited) ? separatorBetween(block, next, doc.eol) : block.after;
  });
  return out;
}
