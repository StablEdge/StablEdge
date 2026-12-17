import { createContext } from "react";

import { DOCX_REVIEW_VIEW } from "../constants";
import { DEFAULT_DOCX_REVIEW_CONFIG, type DocxReviewConfig } from "./review/docxReviewContext";

/**
 * 本节的页码：第一页的页码和全文页数。前面各节量出页数后才定，所以单独走一个 context：
 * 只有各页的页眉页脚层跟着变，纸面（memo）不重渲染、也不重新分页。
 */
export interface DocxPageNumbering {
  first: number;
  total: number;
}

export const DocxPageNumberingContext = createContext<DocxPageNumbering>({ first: 1, total: 0 });

/** 纸面上的页眉 / 页脚层：复制引用、对照台量正文时跳过这一层里的段落。 */
export const HEADER_FOOTER_LAYER_ATTR = "data-docx-page-chrome";
export const HEADER_FOOTER_LAYER_SELECTOR = `[${HEADER_FOOTER_LAYER_ATTR}]`;

/**
 * 页眉 / 页脚按最终状态排、不画修订标记、不可编辑：里面的修订不在修订列表里，不能接受 / 拒绝。
 * 量高度的隐藏流（DocxHeaderFooterMeasure）和画到纸面的层用同一份配置，量到的和画出来的一致。
 */
export const HEADER_FOOTER_REVIEW_CONFIG: DocxReviewConfig = {
  ...DEFAULT_DOCX_REVIEW_CONFIG,
  view: DOCX_REVIEW_VIEW.FINAL,
  layoutView: DOCX_REVIEW_VIEW.FINAL,
  markup: false,
  isParagraphLocked: () => true,
};
