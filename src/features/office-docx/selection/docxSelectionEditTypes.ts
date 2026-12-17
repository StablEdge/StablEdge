/**
 * 选区调范围编辑的口（接口.md §3.0）：写回在 useDocxReviewEditing 里实现 onRangeEdit / checkRange，
 * 选区只调它，不碰 history，也不自己拼 options。
 */
import type { DocxBlockKey, DocxPoint, DocxRange, DocxRangeEditError } from "./docxSelectionTypes";

export interface DocxRangeEditRefusal {
  code: DocxRangeEditError;
  blockIds: readonly DocxBlockKey[];
}

export type DocxRangeEditOutcome =
  | { ok: true; caret: DocxPoint }
  | ({ ok: false } & DocxRangeEditRefusal);

export interface DocxSelectionEditing {
  /** 返回 null：正在写盘，丢掉这次输入（v1.3）。 */
  onRangeEdit: (range: DocxRange, paragraphs: readonly string[]) => DocxRangeEditOutcome | null;
  /** 只检查不改（右键菜单置灰用）；能改返回 null。 */
  checkRange: (range: DocxRange) => DocxRangeEditRefusal | null;
}

/** 粘贴按纯文本，多行拆成多段（Q4）：\r\n、\r、\n 都算换行。 */
const PASTE_LINE_BREAK = /\r\n|\r|\n/;

export function splitPastedText(text: string): string[] {
  return text.split(PASTE_LINE_BREAK);
}
