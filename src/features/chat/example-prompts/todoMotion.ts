/**
 * 待办摞的动画（方案 §12）：展开区揭开 / 收起、展开区里的卡错开升起、顶上那件走后下一件升上来。
 * 没有 Web Animations（jsdom）时都立即完成；减少动态效果时只留淡入淡出。
 */
import { canAnimate, reduceExampleMotion, riseDelay, riseKeyframes } from "./exampleMotion";
import {
  EASE_EMPHASIZED_ACCELERATE,
  EASE_EMPHASIZED_DECELERATE,
  EASE_STANDARD,
  REDUCED_FADE_MS,
  RISE_DURATION_MS,
  RISE_FADE_MS,
  bezierCss,
} from "./motionConstants";
import {
  TODO_CLIP_CLOSED,
  TODO_CLIP_OPEN,
  TODO_COLLAPSE_MS,
  TODO_EXPAND_FROM_OPACITY,
  TODO_EXPAND_MS,
  TODO_NEXT_RISE_PX,
} from "./todoConstants";

const settled = (): void => undefined;

function fade(el: HTMLElement, from: number, to: number): Promise<void> {
  const animation = el.animate([{ opacity: from }, { opacity: to }], {
    duration: REDUCED_FADE_MS,
    easing: bezierCss(EASE_STANDARD),
    fill: "forwards",
  });
  return animation.finished.then(settled, settled);
}

/** 展开区自上而下揭开，里面的卡按阅读顺序错开升起。 */
export function revealExpandedRow(row: HTMLElement | null, cards: readonly HTMLElement[]): void {
  if (!canAnimate(row)) return;
  if (reduceExampleMotion()) {
    void fade(row, 0, 1);
    return;
  }
  row.animate(
    [
      { clipPath: TODO_CLIP_CLOSED, opacity: TODO_EXPAND_FROM_OPACITY },
      { clipPath: TODO_CLIP_OPEN, opacity: 1 },
    ],
    { duration: TODO_EXPAND_MS, easing: bezierCss(EASE_EMPHASIZED_DECELERATE) },
  );
  cards.forEach((card, index) => {
    if (!canAnimate(card)) return;
    card.animate(riseKeyframes(), {
      duration: RISE_DURATION_MS,
      delay: riseDelay(index),
      fill: "backwards",
    });
    card.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: RISE_FADE_MS,
      delay: riseDelay(index),
      easing: bezierCss(EASE_STANDARD),
      fill: "backwards",
    });
  });
}

/** 展开区自下而上收起；播完再让调用方卸掉它（其余卡片随后 FLIP 归位）。 */
export function concealExpandedRow(row: HTMLElement | null): Promise<void> {
  if (!canAnimate(row)) return Promise.resolve();
  if (reduceExampleMotion()) return fade(row, 1, 0);
  const animation = row.animate([{ clipPath: TODO_CLIP_OPEN }, { clipPath: TODO_CLIP_CLOSED }], {
    duration: TODO_COLLAPSE_MS,
    easing: bezierCss(EASE_EMPHASIZED_ACCELERATE),
    fill: "forwards",
  });
  return animation.finished.then(settled, settled);
}

/** 顶上那件走了，下一件从下面 8px 用弹簧升上来。 */
export function riseNextTodo(el: HTMLElement | null): void {
  if (!canAnimate(el)) return;
  if (reduceExampleMotion()) {
    void fade(el, 0, 1);
    return;
  }
  el.animate(riseKeyframes(TODO_NEXT_RISE_PX), { duration: RISE_DURATION_MS });
}
