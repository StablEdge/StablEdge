/** 多行粘贴：按 Markdown 解析成块，插在光标处；粘贴内容里的 1、2 级标题降为章节。 */
import type { BlockDocument, DocBlock } from "./blockTypes";
import { splitBlock, updateBlockText } from "./blockOps";
import { MAX_RESERVED_HEADING_LEVEL, MIN_EDITABLE_HEADING_LEVEL } from "./editorConstants";
import { createBlockId, parseMarkdownBlocks } from "./markdownBlocks";

const LF = "\n";

function normalizePasted(block: DocBlock): DocBlock {
  const fresh = { ...block, id: createBlockId(), source: block.source, edited: true };
  if (fresh.kind === "heading" && fresh.level <= MAX_RESERVED_HEADING_LEVEL) {
    return { ...fresh, level: MIN_EDITABLE_HEADING_LEVEL };
  }
  // 粘贴来的只读语法保持原文，不标记为已编辑，写回时原样输出。
  return fresh.kind === "raw" ? { ...fresh, edited: false } : fresh;
}

export function pasteMarkdownBlocks(
  doc: BlockDocument,
  id: string,
  before: string,
  after: string,
  text: string,
): { doc: BlockDocument; focusId: string } {
  const pasted = parseMarkdownBlocks(text.replace(/\r\n/g, LF)).blocks.map(normalizePasted);
  if (pasted.length === 0) return { doc, focusId: id };
  const split = after.trim()
    ? splitBlock(doc, id, before, after)
    : { doc: updateBlockText(doc, id, before), focusId: id };
  const index = split.doc.blocks.findIndex((block) => block.id === id);
  const blocks = [...split.doc.blocks];
  const anchor = blocks[index];
  const keepAnchor = before.trim().length > 0 || anchor.kind === "code";
  const inserted = pasted.map((block, i) =>
    i === pasted.length - 1 ? { ...block, after: anchor.after } : { ...block, after: LF + LF },
  );
  if (keepAnchor) {
    blocks.splice(index, 1, { ...anchor, after: LF + LF }, ...inserted);
  } else {
    blocks.splice(index, 1, ...inserted);
  }
  const focusId = after.trim() ? split.focusId : (inserted.at(-1)?.id ?? id);
  return { doc: { ...split.doc, blocks }, focusId };
}
