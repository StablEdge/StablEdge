/**
 * Word 跨段选择的三方接口（选区 / 稳定 id / 范围编辑与保存写回）。
 * 约定见 .scratch-review/docx-cross-select/接口.md；签名改动由选区会话统一通知。
 */
import { FIND_CURRENT_PRIORITY } from "../../conversation-find/constants";

/** 段落 / 表格在前端 model 里的身份（即 block.id）。不透明：只比较相等，不解析格式。 */
export type DocxBlockKey = string;

/** 选区端点：正文顶层段落 + 最终版文字（readEditableText 口径）里的 UTF-16 偏移。 */
export interface DocxPoint {
  paragraphId: DocxBlockKey;
  offset: number;
}

/** 按文档顺序排好的范围（start <= end）；两端相同即光标。 */
export interface DocxRange {
  start: DocxPoint;
  end: DocxPoint;
}

export const DOCX_RANGE_EDIT_ERROR = {
  NOT_READY: "notReady",
  READ_ONLY: "readOnly",
  LOCKED: "locked",
  OUTSIDE_BODY: "outsideBody",
  STALE_POINT: "stalePoint",
  IN_DELETED_TEXT: "inDeletedText",
  TRACKED_UNSUPPORTED: "trackedUnsupported",
  PROTECTED: "protected",
} as const;
export type DocxRangeEditError = (typeof DOCX_RANGE_EDIT_ERROR)[keyof typeof DOCX_RANGE_EDIT_ERROR];

/**
 * 选区对外控制口（查找条关闭时设选区、焦点回编辑器会用）。
 * 查找替换不经这里，走写回的 DocxFindReplacing（接口 v1.5）。
 */
export interface DocxSelectionController {
  get(): DocxRange | null;
  set(range: DocxRange, opts?: { reveal?: boolean; focus?: boolean }): DocxRangeEditError | null;
  clear(): void;
  subscribe(listener: () => void): () => void;
}

/** 选区高亮名与优先级：盖在查找当前命中之上。 */
export const DOCX_SELECTION_HIGHLIGHT = "docx-selection";
export const DOCX_SELECTION_PRIORITY = FIND_CURRENT_PRIORITY + 1;
