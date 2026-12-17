export const DOCX_EXT = "docx";
export const TWIPS_PER_INCH = 1440;
export const CSS_PX_PER_INCH = 96;
export const DOCX_ZOOM_MIN = 0.5;
export const DOCX_ZOOM_MAX = 2.2;
export const DOCX_ZOOM_STEP = 0.1;
/** Ctrl+滚轮缩放（11-23 ⑦）：每攒满这么多像素走一档 DOCX_ZOOM_STEP；和 Excel Canvas 同口径。 */
export const DOCX_ZOOM_WHEEL_PX_PER_STEP = 100;
/** WheelEvent.deltaMode：按行 / 按页时换算成像素。 */
export const DOCX_WHEEL_DELTA_MODE_LINE = 1;
export const DOCX_WHEEL_DELTA_MODE_PAGE = 2;
export const DOCX_WHEEL_LINE_PX = 40;
export const DOCX_WHEEL_PAGE_PX = 800;
/** 缩放比例保留到百分之一，免得 0.1 累加出浮点尾差。 */
export const DOCX_ZOOM_PRECISION = 100;
export const DOCX_PARAGRAPH_ESTIMATED_HEIGHT_TWIPS = 360;
export const DOCX_TABLE_ROW_ESTIMATED_HEIGHT_TWIPS = 420;
export const DOCX_DOC_KIND = "docx";

/** 修订三视图：带标记 / 最终版 / 原始版（对齐 Word「所有标记 / 无标记 / 原始版本」）。 */
export const DOCX_REVIEW_VIEW = {
  MARKUP: "markup",
  FINAL: "final",
  ORIGINAL: "original",
} as const;
export type DocxReviewView = (typeof DOCX_REVIEW_VIEW)[keyof typeof DOCX_REVIEW_VIEW];
export const DOCX_REVIEW_VIEW_ORDER: readonly DocxReviewView[] = [
  DOCX_REVIEW_VIEW.MARKUP,
  DOCX_REVIEW_VIEW.FINAL,
  DOCX_REVIEW_VIEW.ORIGINAL,
];
export const DOCX_REVIEW_DEFAULT_VIEW: DocxReviewView = DOCX_REVIEW_VIEW.MARKUP;

// 纸内颜色（与纸面 #000000 正文同属文档保真色，不随应用主题变化）。
/**
 * 作者色板：按作者首次出现的顺序从头取（见 createAuthorColorOf），所以按色相间隔排：
 * 蓝、红、绿、紫、橙、青、粉、棕，前三四位作者一眼分得开。移动修订也用作者色（双线区分），与 WPS 一致。
 */
export const DOCX_REVIEW_AUTHOR_COLORS: readonly string[] = [
  "#1F5FAD",
  "#B4232A",
  "#2E7D32",
  "#7B2D9E",
  "#B35A00",
  "#00796B",
  "#AD1457",
  "#6D4C41",
];
/** 页边变更竖线（格式修订、段落标记修订、内容修订所在行）。 */
export const DOCX_REVIEW_CHANGE_BAR_COLOR = "#808080";
/** 批注锚点底色 = 作者色 + 透明度（8 位 hex 的 alpha 段）。 */
export const DOCX_COMMENT_ANCHOR_ALPHA = "40";
export const DOCX_COMMENT_ANCHOR_ACTIVE_ALPHA = "80";
/** 段落标记修订的显示符号（Word 显示编辑标记时的 ¶）。 */
export const DOCX_PARAGRAPH_MARK_GLYPH = "\u00b6";
/** 注音字（画在被注字上方、不占行，见 ui/docxRuby）：读回正文、分页量行时都跳过。 */
export const DOCX_RUBY_TEXT_SELECTOR = "[data-docx-ruby-text]";

/** 页边标记区（未缩放 px，随页面一起缩放）。 */
export const DOCX_MARKUP_RAIL_WIDTH_PX = 240;
export const DOCX_MARKUP_RAIL_GAP_PX = 12;
/** 气泡右边到批注栏右沿的留白：批注栏会裁掉溢出，留白放选中时的描边和阴影。 */
export const DOCX_MARKUP_RAIL_END_PX = 8;
export const DOCX_COMMENT_BUBBLE_GAP_PX = 8;
export const DOCX_COMMENT_BUBBLE_ESTIMATED_HEIGHT_PX = 64;
/**
 * 带标记视图用气泡模式（WPS 的默认样子）：正文按最终状态排，被删文字和格式修订列在批注栏的修订气泡里，
 * 气泡和批注用连线指回正文。关掉 = 被删文字留在行内画删除线、不画连线（改这一个值即可切换）。
 */
export const DOCX_REVIEW_BALLOON_MODE = true;
/** 修订气泡里被删的原文先收成这么多行；超过这个字数或换行数才给「展开」按钮。 */
export const DOCX_BALLOON_COLLAPSE_LINES = 6;
export const DOCX_BALLOON_COLLAPSE_CHARS = 90;
/** 连线接到气泡左缘、距气泡顶边的距离；线宽；线的不透明度（穿过正文行底，压淡一些）。 */
export const DOCX_MARKUP_CONNECTOR_ATTACH_PX = 12;
export const DOCX_MARKUP_CONNECTOR_WIDTH_PX = 0.75;
export const DOCX_MARKUP_CONNECTOR_OPACITY = 0.7;
/**
 * 变更竖线到版心边的距离。竖线画在外侧页边：奇数页在版心左边、偶数页在右边（WPS 实测，
 * 多页修订文档的第 2 页竖线在版心右侧，第 1、3 页在左侧）。
 */
export const DOCX_CHANGE_BAR_OFFSET_PX = 12;
/** data-docx-changed 的取值：只标有改动的行（段落的内容修订）；空串 = 整块都标（表格行、段落属性修订）。 */
export const DOCX_CHANGED_LINES = "lines";
export const DOCX_CHANGE_BAR_WIDTH_PX = 1;

/** 编辑交互（第 4 期）：写入成功提示的停留时间；修订人输入框最大长度；批注回复框行数。 */
export const DOCX_REVIEW_NOTICE_MS = 6000;
export const DOCX_REVISION_AUTHOR_MAX_LENGTH = 64;
export const DOCX_COMMENT_INPUT_ROWS = 3;
/**
 * 撤销栈（修订 / 批注写入与文字编辑共用一套）：每个文件最多保留的条目数，超出丢最旧的；
 * 最多保留历史的文件数，按最近使用淘汰（与草稿缓存 OFFICE_DRAFT_CACHE_MAX 同口径）。
 */
export const DOCX_HISTORY_LIMIT = 100;
export const DOCX_HISTORY_FILE_MAX = 16;
/** 修订弹出框相对点击的修订文字下沿的间距（px）。 */
export const DOCX_REVISION_POPOVER_GAP_PX = 4;
