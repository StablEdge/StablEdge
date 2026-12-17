/**
 * NoticeStrip 精简变体（单行吸顶条）的尺寸与动效常量。
 */

/** 零宽字符：撑出一行正文行高，不占宽度（单行条与单行用户气泡同高，随字号档变化）。 */
export const NOTICE_ROW_STRUT = "\u200b";

/** 段与段之间的分隔符（「标签 · 来源 · 标题」）。 */
export const NOTICE_SEGMENT_SEPARATOR = "·";

/** 来源段最大宽度（px），超出省略；标题占剩余宽度。 */
export const NOTICE_COMPACT_ORIGIN_MAX_PX = 160;

/** 悬停变色时长（ms）。 */
export const NOTICE_HOVER_MS = 120;

/** 提示条动效唯一的缓动曲线（悬停变色、吸顶淡入共用）。 */
export const NOTICE_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
