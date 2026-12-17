/**
 * 文件标签内「源码 | 预览」并排（P7）的常量。
 */

/** UI 偏好键：并排时左栏（源码）所占比例，全局一个值，跨重启保留。 */
export const PREF_KEY_EDITOR_PREVIEW_SPLIT_RATIO = "editor.previewSplitRatio";

export const PREVIEW_SPLIT_RATIO_DEFAULT = 0.5;
export const PREVIEW_SPLIT_RATIO_MIN = 0.2;
export const PREVIEW_SPLIT_RATIO_MAX = 0.8;

/** 每栏至少这么宽（px），拖动时两侧都不会被挤到看不清。 */
export const PREVIEW_SPLIT_PANE_MIN_PX = 280;

/** 容器宽度低于此值（px）时临时只显示预览一栏，不改写用户的选择。 */
export const PREVIEW_SPLIT_MIN_WIDTH = 640;

/** 快捷键文案里 Mod 键之后的部分：`Ctrl/⌘+K V`。 */
export const PREVIEW_SPLIT_SHORTCUT_SUFFIX = "K V";

export const PREVIEW_SPLIT_TEST_ID = {
  ROOT: "preview-split",
  CODE_PANE: "preview-split-code",
  PREVIEW_PANE: "preview-split-preview",
  NARROW_HINT: "preview-split-narrow-hint",
} as const;

/** 比例比较的容差：小于它视为没变化，不触发重渲。 */
export const PREVIEW_SPLIT_RATIO_EPSILON = 0.0001;

export const PERCENT_SCALE = 100;
