/**
 * 通用固定工具条（ResponsiveToolbar）的样式与阈值。
 *
 * 规矩：工具条里的文字一律不折行（容器整体 whitespace-nowrap，子项不被压到 min-content）；
 * 一行放不下时先收成「只显示图标」（文字留给读屏和悬停提示），还放不下才允许换行。
 */

/** scrollWidth 与 clientWidth 的差超过这个值才算溢出（吸收亚像素取整误差）。 */
export const TOOLBAR_OVERFLOW_TOLERANCE_PX = 1;

/**
 * 容器公共部分：居中、文字不折行；直接子项除了自带 `truncate` 的（路径、提示语）都不被压缩，
 * 按钮 / 分组保持自身宽度。`flex-1` 的占位项基准宽度为 0，照样伸缩。
 * 调用方再补 gap / padding / 边框等外观。
 */
export const RESPONSIVE_TOOLBAR_BASE_CLASS =
  "flex min-w-0 items-center whitespace-nowrap [&>*:not(.truncate)]:shrink-0";
/** 完整模式：单行不换行，放不下时内容溢出，由 useCompactToolbar 量到后切到收起模式。 */
export const RESPONSIVE_TOOLBAR_FULL_CLASS = "flex-nowrap";
/** 收起模式：只显示图标；连图标都放不下时整按钮换到下一行，按钮本身仍不被压缩。 */
export const RESPONSIVE_TOOLBAR_COMPACT_CLASS = "flex-wrap";

/** 按钮文字：完整模式正常显示（不折行），收起模式只留给读屏（按钮的无障碍名称不变）。 */
export const TOOLBAR_LABEL_CLASS = "whitespace-nowrap";
export const TOOLBAR_LABEL_COMPACT_CLASS = "sr-only";

/** 收起模式时容器上的标记（样式、测试和调试用）。 */
export const TOOLBAR_COMPACT_ATTR = "data-toolbar-compact";
