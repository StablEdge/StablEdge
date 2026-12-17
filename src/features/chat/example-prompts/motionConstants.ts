/**
 * 示例卡动画参数（方案 §12，原型里就是这套）。
 * 曲线取 Material 3 的 easing 令牌；卡片上升用弹簧（response + dampingFraction，iOS 的描述方式）。
 */

export type BezierPoints = readonly [number, number, number, number];

/** 进场：emphasized decelerate。 */
export const EASE_EMPHASIZED_DECELERATE: BezierPoints = [0.05, 0.7, 0.1, 1];
/** 退场：emphasized accelerate。 */
export const EASE_EMPHASIZED_ACCELERATE: BezierPoints = [0.3, 0, 0.8, 0.15];
/** 屏内移动、淡入淡出：standard。 */
export const EASE_STANDARD: BezierPoints = [0.2, 0, 0, 1];

export function bezierCss(points: BezierPoints): string {
  return `cubic-bezier(${points.join(",")})`;
}

/** 下滑展开：页面滚到输入框离顶部这么远（或滚到底）。 */
export const REVEAL_SCROLL_MS = 520;
export const REVEAL_SCROLL_TOP_GAP_PX = 16;

/** 卡片上升的弹簧：response 0.5s、dampingFraction 0.82，过冲约 1%。 */
export const RISE_SPRING_RESPONSE_S = 0.5;
export const RISE_SPRING_DAMPING = 0.82;
/** 弹簧在这段时间里基本停稳；按这个长度采样成关键帧。 */
export const RISE_DURATION_MS = 450;
export const RISE_KEYFRAME_STEPS = 24;
export const RISE_DISTANCE_PX = 24;
export const RISE_START_DELAY_MS = 80;
export const RISE_STAGGER_MS = 24;
/** 最多错开这么多张，后面的和第 12 张同时起步。 */
export const RISE_STAGGER_MAX_STEPS = 12;

/** 被盖住的卡片的不透明度；展开时淡到 1。 */
export const FOLDED_CARD_OPACITY = 0.45;
export const RISE_FADE_MS = 240;
export const FOG_FADE_MS = 200;

/** 回顶收起：卡片下沉、变淡，不错开。 */
export const COLLAPSE_MS = 260;

/** 藏掉一张：缩小淡出，其余补位。 */
export const CARD_EXIT_MS = 160;
export const CARD_EXIT_SCALE = 0.96;
export const CARD_REFLOW_MS = 320;

/** 减少动态效果 / 低图形模式：不位移不缩放，只留淡入淡出。 */
export const REDUCED_FADE_MS = 150;

/** 滚动到顶的判定余量（px）：亚像素滚动停在 0.5 之类的位置也算到顶。 */
export const SCROLL_TOP_EPSILON_PX = 1;

/** 折叠时这些键会触发展开（焦点不在输入控件上时）。 */
export const REVEAL_KEYS: ReadonlySet<string> = new Set(["ArrowDown", "PageDown", "End", " "]);

export const MS_PER_SECOND = 1000;
