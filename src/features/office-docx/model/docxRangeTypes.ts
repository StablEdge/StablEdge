/**
 * 跨段范围编辑的选项与结果类型（接口.md §3.0）。docxRangeEdit 与 docxRangeCheck 都用，单独放一处，
 * 两者之间只留 edit → check 一个方向的依赖。
 */
import type { DocxBlockKey, DocxPoint, DocxRangeEditError } from "../selection/docxSelectionTypes";
import type { DocxParagraphModel } from "../ui/review/docxReviewModel";
import type { DocxModel } from "./docxModel";

export interface DocxRangeEditOptions {
  /** 修订模式：删除记成 del（含段落标记）、新文字记成 ins，不合并段落。 */
  tracked: { author: string } | null;
  readOnly: boolean;
  isLocked: (block: DocxParagraphModel) => boolean;
}

export interface DocxRangeEditOk {
  ok: true;
  model: DocxModel;
  caret: DocxPoint;
  /** 交给 history.recordText(before, after)：一步撤销。 */
  undo: { before: DocxModel; after: DocxModel };
}

export interface DocxRangeEditFail {
  ok: false;
  code: DocxRangeEditError;
  blockIds: DocxBlockKey[];
}
