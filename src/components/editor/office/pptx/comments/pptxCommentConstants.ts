/**
 * PPT 批注常量。部件 / 关系 / 扩展 URI 与 office-worker/pptx-comments-constants.mjs 同口径
 * （前端只读，写入一律经 worker）。
 */

export const PPTX_COMMENT_FORMAT = {
  NONE: "none",
  LEGACY: "legacy",
  MODERN: "modern",
  MIXED: "mixed",
} as const;
export type PptxCommentFormat = (typeof PPTX_COMMENT_FORMAT)[keyof typeof PPTX_COMMENT_FORMAT];

/** 文件里没有批注时新批注的格式：与 worker 的 PPTX_COMMENT_NEW_FORMAT 一致。 */
export const PPTX_COMMENT_NEW_FORMAT: PptxCommentFormat = PPTX_COMMENT_FORMAT.LEGACY;

export const PPTX_COMMENT_REL = {
  LEGACY_AUTHORS:
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors",
  LEGACY_COMMENTS: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
  MODERN_AUTHORS: "http://schemas.microsoft.com/office/2018/10/relationships/authors",
  MODERN_COMMENTS: "http://schemas.microsoft.com/office/2018/10/relationships/comments",
} as const;

export const PPTX_PRESENTATION_PART = "ppt/presentation.xml";
export const PPTX_LEGACY_THREADING_EXT_URI = "{C676402C-5697-4E1C-873F-D02D1690AC5C}";
/** 经典批注坐标单位：1/8 磅 = 1587.5 EMU。 */
export const PPTX_EMU_PER_LEGACY_POS_UNIT = 1587.5;
export const PPTX_MODERN_RESOLVED_STATUSES: readonly string[] = ["resolved", "closed"];
export const PPTX_NON_OBJECT_MONIKERS: readonly string[] = ["docMk", "sldMk", "txMk"];
export const PPTX_MODERN_ANCHOR_LISTS: readonly string[] = [
  "sldMkLst",
  "deMkLst",
  "txMkLst",
  "unknownAnchor",
];

/** 批注 op 的 kind（与 OfficeOp 一致）。 */
export const PPTX_COMMENT_OP = {
  ADD: "pptx_add_comment",
  REPLY: "pptx_reply_comment",
  UPDATE: "pptx_update_comment",
  SET_DONE: "pptx_set_comment_done",
  DELETE: "pptx_delete_comment",
} as const;

/** 批注栏：本页 / 全部。 */
export const PPTX_COMMENT_SCOPE = { SLIDE: "slide", ALL: "all" } as const;
export type PptxCommentScope = (typeof PPTX_COMMENT_SCOPE)[keyof typeof PPTX_COMMENT_SCOPE];

/**
 * 批注栏（连同画布上的批注标记）打开文件时默认收起（用户 11-22 定）：有批注时由「显示批注」按钮上的
 * 角标提示，用户自己点开。
 */
export const PPTX_COMMENT_PANE_DEFAULT_VISIBLE = false;
/** = Word 批注栏宽 240 + 卡片内边距。 */
export const PPTX_COMMENT_PANE_WIDTH_PX = 280;
/** 新批注放在选中对象左上角再往右上偏一点（0.1 英寸）。 */
export const PPTX_COMMENT_MARKER_OFFSET_EMU = 91440;
/** 同一位置已有标记时依次错开的步长（0.25 英寸）。 */
export const PPTX_COMMENT_STACK_STEP_EMU = 228600;
/** 错开最多试几次（再多就叠在最后一个位置）。 */
export const PPTX_COMMENT_STACK_MAX = 20;
/** 画布标记直径（屏幕 px，不随缩放）。 */
export const PPTX_COMMENT_MARKER_PX = 26;
export const PPTX_COMMENT_INPUT_ROWS = 3;
export const PPTX_COMMENT_NOTICE_MS = 4000;
export const PPTX_COMMENT_SUBMIT_KEY = "Enter";
export const PPTX_COMMENT_CANCEL_KEY = "Escape";

/** 功能区「显示批注」开关与它的计数角标（测试、截图定位用）。 */
export const PPTX_COMMENT_TEST_ID = {
  SHOW_BUTTON: "pptx-comments-show",
  COUNT_BADGE: "pptx-comments-count",
} as const;

export const PPTX_COMMENT_DATA_ATTR = {
  THREAD: "data-pptx-comment-thread",
  MARKER: "data-pptx-comment-marker",
} as const;
