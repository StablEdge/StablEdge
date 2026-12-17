import type { OfficeOp } from "../../../generated/commands";

/** 跨段替换的 op kind（与 office-worker `docx_replace_range`、宿主 `OfficeOp::DocxReplaceRange` 同值）。 */
export const DOCX_REPLACE_RANGE_KIND = "docx_replace_range";
/** 改段落文字的 op kind（与 office-worker / 宿主同值）。 */
export const DOCX_REPLACE_TEXT_KIND = "docx_replace_paragraph_text";

export type DocxReplaceRangeOpOf = Extract<OfficeOp, { kind: typeof DOCX_REPLACE_RANGE_KIND }>;
export type DocxReplaceTextOpOf = Extract<OfficeOp, { kind: typeof DOCX_REPLACE_TEXT_KIND }>;

/** worker 的正文顶层段落位置号（`p<n>`，数正文顶层 w:p，含界面不显示的空分节段）。 */
export const WIRE_PARAGRAPH_ID = /^p(\d+)$/;
export const WIRE_PARAGRAPH_PREFIX = "p";
export const DECIMAL_RADIX = 10;

/** 本地新建的 run 的 id 后缀（保存后按磁盘重新解析换掉）。 */
export const RANGE_RUN_SUFFIX = "~range";

/** 粘贴的纯文本按这些换行拆成段落。 */
export const PASTE_LINE_BREAK = /\r\n|\r|\n|\u2029/;
