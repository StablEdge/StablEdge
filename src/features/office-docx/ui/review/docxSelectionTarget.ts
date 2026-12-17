import { readEditableText } from "../docxEditableText";

/** 新建批注的目标：正文段落 id + 最终版文字里的 UTF-16 区间 [start, end)。 */
export interface DocxCommentTarget {
  paragraphId: string;
  start: number;
  end: number;
  /** 选中的文字（最终版口径），用于在输入框上方提示。 */
  quote: string;
}

const PARAGRAPH_SELECTOR = "[data-docx-page] p[data-docx-block-id]";

function paragraphOf(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return element?.closest<HTMLElement>(PARAGRAPH_SELECTOR) ?? null;
}

/**
 * 段落开头到 (node, offset) 的最终版文字长度：复用编辑读回的口径（tab 记一个字符，
 * 跳过编号、被删文字、段落标记），与 worker 的批注偏移一致。
 */
function finalOffset(paragraph: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.setStart(paragraph, 0);
  range.setEnd(node, offset);
  const holder = document.createElement("div");
  holder.appendChild(range.cloneContents());
  return readEditableText(holder).length;
}

/**
 * 当前选区 → 批注目标。只支持同一个正文段落内的非空选区（跨段、表格单元格、编辑中的段落都返回 null）；
 * 选区端点落在被删文字里时归到被删文字所在的位置。
 */
export function commentTargetOfSelection(selection: Selection | null): DocxCommentTarget | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const paragraph = paragraphOf(range.startContainer);
  if (!paragraph || paragraphOf(range.endContainer) !== paragraph) return null;
  if (paragraph.getAttribute("contenteditable") === "true") return null;
  const paragraphId = paragraph.dataset.docxBlockId;
  if (!paragraphId) return null;
  const start = finalOffset(paragraph, range.startContainer, range.startOffset);
  const end = finalOffset(paragraph, range.endContainer, range.endOffset);
  if (end <= start) return null;
  const quote = readEditableText(paragraph).slice(start, end);
  return { paragraphId, start, end, quote };
}
