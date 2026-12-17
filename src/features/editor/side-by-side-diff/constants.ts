/**
 * 编辑器并排 diff（0.4.5 §2.三十八）的常量。
 */

/** UI 偏好键：对比视图的「并排 / 单栏」选择，跨重启保留。 */
export const PREF_KEY_EDITOR_DIFF_LAYOUT = "editor.diffLayout";

export const DIFF_LAYOUT = {
  SIDE_BY_SIDE: "sideBySide",
  INLINE: "inline",
} as const;

export type DiffLayout = (typeof DIFF_LAYOUT)[keyof typeof DIFF_LAYOUT];

export const DEFAULT_DIFF_LAYOUT: DiffLayout = DIFF_LAYOUT.SIDE_BY_SIDE;

/** 对比基准：本对话改动前（与改动文件栏同一口径）或 Git HEAD。 */
export const DIFF_BASE = {
  THREAD: "thread",
  HEAD: "head",
} as const;

export type DiffBase = (typeof DIFF_BASE)[keyof typeof DIFF_BASE];

/** 对比区宽度低于此值（px）时并排自动退回单栏：两侧各约 45 列等宽字符。 */
export const DIFF_SIDE_BY_SIDE_MIN_WIDTH = 720;

/** 对比区宽度变化后重算布局的防抖（ms），避免拖动分屏时反复重排。 */
export const DIFF_WIDTH_SETTLE_MS = 80;

/** 对比视图容器类名，与 `sideBySideDiff.css` 配对，用于把 Monaco diff 色换成语义色。 */
export const SIDE_BY_SIDE_DIFF_ROOT_CLASS = "sd-side-by-side-diff";
