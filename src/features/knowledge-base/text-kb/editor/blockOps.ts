/** 分块文档的纯函数编辑操作；每次返回新文档，被改动的块标记 `edited`。 */
import type { BlockDocument, BlockStyle, DocBlock, ListBlock } from "./blockTypes";
import { LIST_CONTENT_GAP, MAX_RESERVED_HEADING_LEVEL } from "./editorConstants";
import { escapeInlineText, inlineToPlain, parseInline, toSingleLine } from "./inlineMarkdown";
import { createBlockId } from "./markdownBlocks";

const LF = "\n";

/** 只读块：编辑器不认识的语法，以及正文里不该出现的 1、2 级标题。 */
export function isLockedBlock(block: DocBlock): boolean {
  return (
    block.kind === "raw" || (block.kind === "heading" && block.level <= MAX_RESERVED_HEADING_LEVEL)
  );
}

function replaceBlock(doc: BlockDocument, id: string, next: (b: DocBlock) => DocBlock) {
  return {
    ...doc,
    blocks: doc.blocks.map((block) =>
      block.id === id && !isLockedBlock(block) ? { ...next(block), edited: true } : block,
    ),
  };
}

/** 块的可编辑文字（行内 Markdown）；代码块返回转义后的纯文本。 */
export function blockInlineText(block: DocBlock): string {
  if (block.kind === "code") return escapeInlineText(block.code);
  if (block.kind === "raw") return "";
  return block.text;
}

export function updateBlockText(doc: BlockDocument, id: string, text: string): BlockDocument {
  return replaceBlock(doc, id, (block) => {
    if (block.kind === "code") return { ...block, code: text };
    if (block.kind === "heading") return { ...block, text: toSingleLine(text) };
    if (block.kind === "raw") return block;
    return { ...block, text };
  });
}

export function updateCodeLang(doc: BlockDocument, id: string, lang: string): BlockDocument {
  return replaceBlock(doc, id, (block) => (block.kind === "code" ? { ...block, lang } : block));
}

function baseOf(block: DocBlock) {
  return { id: block.id, source: block.source, after: block.after, edited: true };
}

function styledBlock(block: DocBlock, style: BlockStyle, text: string): DocBlock {
  const base = baseOf(block);
  switch (style.kind) {
    case "heading":
      return { ...base, kind: "heading", level: style.level, text: toSingleLine(text) };
    case "paragraph":
      return { ...base, kind: "paragraph", text };
    case "list":
      return {
        ...base,
        kind: "list",
        ordered: style.ordered,
        indent: block.kind === "list" ? block.indent : 0,
        marker: block.kind === "list" ? block.marker : "",
        text,
      };
    case "code":
      return { ...base, kind: "code", lang: "", code: inlineToPlain(parseInline(text)) };
  }
}

export function setBlockStyle(doc: BlockDocument, id: string, style: BlockStyle): BlockDocument {
  return replaceBlock(doc, id, (block) => styledBlock(block, style, blockInlineText(block)));
}

/** 新块：列表延续同类列表项，其余回到正文段落。 */
function continuationBlock(block: DocBlock, text: string): DocBlock {
  const base = { id: createBlockId(), source: "", after: block.after, edited: true };
  if (block.kind === "list") return { ...block, ...base, marker: "", text };
  return { ...base, kind: "paragraph", text };
}

/** 在块内光标处拆开：前半留在原块，后半成为新块。返回新块 id 供聚焦。 */
export function splitBlock(
  doc: BlockDocument,
  id: string,
  before: string,
  after: string,
): { doc: BlockDocument; focusId: string } {
  const index = doc.blocks.findIndex((block) => block.id === id);
  const current = doc.blocks[index];
  if (!current || isLockedBlock(current)) return { doc, focusId: id };
  // 空列表项上回车：退出列表，变成段落（常见编辑器行为）。
  if (current.kind === "list" && !before.trim() && !after.trim()) {
    return { doc: setBlockStyle(doc, id, { kind: "paragraph" }), focusId: id };
  }
  const updated = updateBlockText(doc, id, before).blocks[index];
  const inserted = continuationBlock(updated, after);
  const blocks = [...doc.blocks];
  blocks.splice(index, 1, { ...updated, after: LF }, inserted);
  return { doc: { ...doc, blocks }, focusId: inserted.id };
}

/** 插入一个空段落（在文档末尾或指定块之后）。 */
export function insertParagraphAfter(
  doc: BlockDocument,
  id: string | null,
): { doc: BlockDocument; focusId: string } {
  const index = id === null ? doc.blocks.length - 1 : doc.blocks.findIndex((b) => b.id === id);
  const anchor = doc.blocks[index];
  const block: DocBlock = {
    id: createBlockId(),
    kind: "paragraph",
    text: "",
    source: "",
    after: anchor ? anchor.after : doc.eol,
    edited: true,
  };
  const blocks = [...doc.blocks];
  if (anchor) blocks[index] = { ...anchor, after: LF };
  blocks.splice(index + 1, 0, block);
  return { doc: { ...doc, blocks }, focusId: block.id };
}

/** 行首退格：与上一个可编辑块合并；上一个是只读块时不合并。返回应聚焦的块。 */
export function mergeWithPrevious(
  doc: BlockDocument,
  id: string,
): { doc: BlockDocument; focusId: string } | null {
  const index = doc.blocks.findIndex((block) => block.id === id);
  const current = doc.blocks[index];
  const prev = doc.blocks[index - 1];
  if (!current || isLockedBlock(current)) return null;
  if (current.kind === "list") {
    return { doc: setBlockStyle(doc, id, { kind: "paragraph" }), focusId: id };
  }
  if (!prev || isLockedBlock(prev)) return null;
  const merged = updateBlockText(doc, prev.id, blockInlineText(prev) + blockInlineText(current));
  const blocks = merged.blocks.filter((block) => block.id !== id);
  const mergedIndex = blocks.findIndex((block) => block.id === prev.id);
  blocks[mergedIndex] = { ...blocks[mergedIndex], after: current.after };
  return { doc: { ...merged, blocks }, focusId: prev.id };
}

export function removeBlock(doc: BlockDocument, id: string): BlockDocument {
  const index = doc.blocks.findIndex((block) => block.id === id);
  const current = doc.blocks[index];
  if (!current || isLockedBlock(current)) return doc;
  const blocks = doc.blocks.filter((block) => block.id !== id);
  const prev = blocks[index - 1];
  // 保留两侧分隔里更宽的那个：删掉列表末项后，后面的段落不能贴上来变成续行。
  if (prev && lineBreaks(current.after) > lineBreaks(prev.after)) {
    blocks[index - 1] = { ...prev, after: current.after };
  }
  return { ...doc, blocks };
}

function contentOffset(block: ListBlock): number {
  const marker = block.marker || (block.ordered ? "1." : "-");
  return block.indent + marker.length + LIST_CONTENT_GAP;
}

/** Tab / Shift+Tab：缩进到上一项的正文起点，或退回上一层的缩进。 */
export function shiftListIndent(doc: BlockDocument, id: string, direction: 1 | -1): BlockDocument {
  const index = doc.blocks.findIndex((block) => block.id === id);
  const current = doc.blocks[index];
  if (current?.kind !== "list") return doc;
  let target = current.indent;
  for (let i = index - 1; i >= 0; i -= 1) {
    const prev = doc.blocks[i];
    if (prev.kind !== "list") break;
    if (direction === 1 && prev.indent <= current.indent) {
      target = contentOffset(prev);
      break;
    }
    if (direction === -1 && prev.indent < current.indent) {
      target = prev.indent;
      break;
    }
  }
  if (target === current.indent) return doc;
  return replaceBlock(doc, id, (block) => ({ ...block, indent: target }) as DocBlock);
}

function lineBreaks(text: string): number {
  return text.split(LF).length - 1;
}
