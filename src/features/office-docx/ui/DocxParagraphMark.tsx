import type { CSSProperties, ReactNode } from "react";

import { DOCX_PARAGRAPH_MARK_GLYPH } from "../constants";
import type { DocxReviewConfig } from "./review/docxReviewContext";
import { isMoveRevision, type DocxParagraphModel } from "./review/docxReviewModel";

/**
 * 段落标记修订（插入 / 删除段落符、段落标记格式修订）：带标记视图在段末画 ¶，
 * 不可编辑、不进读回（data-docx-review-mark）。正文段落与单元格段落共用。
 * 写成普通函数而不是组件（review 由调用方传入）：绝大多数段落没有它，大文档里每段少一层 fiber，DOM 不变。
 * raise：段落文字的基线上移（见 docxBaselineShift），¶ 跟着文字走。
 * 气泡模式下被删的段落标记不画：正文按最终状态排，这处删除在批注栏的修订气泡里。
 */
export function paragraphMark(
  block: DocxParagraphModel,
  review: DocxReviewConfig,
  raise?: CSSProperties,
): ReactNode {
  if (!review.markup) return null;
  const revision = block.markRevision;
  const formatChange = block.markFormatChange;
  if (!revision && !formatChange) return null;
  const deleted = revision?.kind === "del" || revision?.kind === "moveFrom";
  if (review.balloons && deleted && !formatChange) return null;
  return (
    <span
      data-docx-review-mark=""
      data-docx-revision={revision?.kind}
      contentEditable={false}
      title={
        revision
          ? review.describeParagraphMark(revision)
          : formatChange
            ? review.describeFormatChange(formatChange)
            : undefined
      }
      style={{
        color: revision ? review.colorOf(revision.author) : undefined,
        textDecorationLine: revision ? (deleted ? "line-through" : "underline") : undefined,
        textDecorationStyle: revision && isMoveRevision(revision) ? "double" : undefined,
        ...raise,
      }}
    >
      {DOCX_PARAGRAPH_MARK_GLYPH}
    </span>
  );
}
