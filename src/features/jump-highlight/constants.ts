/**
 * 跳转落点高亮（问题导航、系统卡片 / 问题卡、桌面通知、全局搜索、Ctrl+F 兜底共用）：
 * 落点只把底色闪一下，再按 JUMP_HIGHLIGHT_MS 淡回原色。样式见同目录 jumpHighlight.css，
 * 颜色、内边距、圆角读 index.css 的 --jump-highlight-* 主题 token。
 */

/** 闪现到淡回的总时长；到时摘掉标记。CSS 动画时长由 TS 按它写进 JUMP_HIGHLIGHT_DURATION_VAR。 */
export const JUMP_HIGHLIGHT_MS = 2400;

/** 落点上的标记属性，值是 JUMP_HIGHLIGHT_KIND 之一。 */
export const JUMP_HIGHLIGHT_ATTR = "data-jump-highlight";

/**
 * 两种落点：
 * - `surface`：自带圆角底色的面板（用户气泡、模型切换分割线），直接让它的底色闪一下；
 * - `block`：没有气泡的正文（Agent 回复等），在内容下面垫一层圆角底色，左右各外扩一点，
 *   不改元素自身的尺寸与位置。
 */
export const JUMP_HIGHLIGHT_KIND = {
  SURFACE: "surface",
  BLOCK: "block",
} as const;
export type JumpHighlightKind = (typeof JUMP_HIGHLIGHT_KIND)[keyof typeof JUMP_HIGHLIGHT_KIND];

/** 写给 CSS 动画的时长变量（内联在落点上，值来自 JUMP_HIGHLIGHT_MS）。 */
export const JUMP_HIGHLIGHT_DURATION_VAR = "--jump-highlight-duration";

/** index.css 里的主题 token 名：闪现底色、block 落点的外扩内边距与圆角。 */
export const JUMP_HIGHLIGHT_TOKEN = {
  BG: "--jump-highlight-bg",
  PAD_X: "--jump-highlight-pad-x",
  PAD_Y: "--jump-highlight-pad-y",
  RADIUS: "--jump-highlight-radius",
} as const;
