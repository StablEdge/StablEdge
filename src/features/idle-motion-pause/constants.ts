/** Linux 空闲暂停装饰动画（`index.ts` 与 `idleMotionPause.css` 共用的契约值）。 */

/** 连续这么久没有键鼠输入就算空闲；窗口一直有焦点但没人用时，靠它停掉常驻的装饰动画。 */
export const IDLE_MOTION_IDLE_MS = 60_000;

/**
 * 挂在 `<html>` 上的暂停开关。`idleMotionPause.css` 的三条规则只认这一对属性名 / 值，
 * 改这里必须同步改样式文件（`idleMotionPause.css.test.ts` 会比对）。
 */
export const IDLE_MOTION_ATTR = "data-sd-idle-motion";
export const IDLE_MOTION_PAUSED = "paused";

/** 指针移动事件：坐标和上一次相同的不算输入（见 `index.ts`）。 */
export const IDLE_MOTION_POINTER_MOVE = "pointermove";

/** 任一事件都算一次用户输入，把「空闲」这一条清掉。 */
export const IDLE_MOTION_INPUT_EVENTS = [
  IDLE_MOTION_POINTER_MOVE,
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const satisfies readonly (keyof WindowEventMap)[];

/**
 * 挂在 `window` 上、捕获阶段先拿到：页面里的 `stopPropagation` 挡不住；
 * `passive` 让滚轮 / 触摸不必等监听器跑完再滚动。
 */
export const IDLE_MOTION_LISTENER_OPTIONS: AddEventListenerOptions = {
  passive: true,
  capture: true,
};

/** 页面可见性：只有 `visible` 算可见（`hidden` 及旧引擎的 `prerender` 都按不可见暂停）。 */
export const IDLE_MOTION_VISIBILITY_EVENT = "visibilitychange";
export const IDLE_MOTION_VISIBLE_STATE: DocumentVisibilityState = "visible";
