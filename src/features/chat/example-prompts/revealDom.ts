/**
 * 下滑展开用到的 DOM 操作：找滚动根、量位置、给卡片和页面内容挂 Web Animations。
 *
 * 卡片区挂在输入区（对话视图里 chat-composer-overlay 那一层）里面，输入区的上一个兄弟是消息列表
 * （空白时就是问候语）。展开时输入区变高，居中布局会让问候语和输入框一下子往上跳；这里把这一跳
 * 和随后的滚动合成一段连续的位移（FLIP），看上去就是整页平滑上移。
 */
import { THREAD_VIEW_ACTIVE_ATTR } from "../useFloatingComposer";
import { EXAMPLE_CARD_KEY_ATTR } from "./constants";
import { canAnimate, riseDelay, riseKeyframes } from "./exampleMotion";
import {
  COLLAPSE_MS,
  EASE_EMPHASIZED_ACCELERATE,
  EASE_STANDARD,
  FOLDED_CARD_OPACITY,
  REDUCED_FADE_MS,
  REVEAL_SCROLL_TOP_GAP_PX,
  RISE_DISTANCE_PX,
  RISE_DURATION_MS,
  RISE_FADE_MS,
  bezierCss,
  type BezierPoints,
} from "./motionConstants";

/** 位移小于这个值（px）就不补动画。 */
const SHIFT_MIN_PX = 0.5;

export function scrollRootOf(wrap: HTMLElement | null): HTMLElement | null {
  return wrap?.closest<HTMLElement>(`[${THREAD_VIEW_ACTIVE_ATTR}="true"]`) ?? null;
}

export function cardsIn(container: HTMLElement | null): HTMLElement[] {
  return container
    ? Array.from(container.querySelectorAll<HTMLElement>(`[${EXAMPLE_CARD_KEY_ATTR}]`))
    : [];
}

/** 输入区（卡片区的父节点）；滚动目标按它的顶边算。 */
function composerAnchor(wrap: HTMLElement): HTMLElement {
  return wrap.parentElement ?? wrap;
}

/** 输入区顶边相对视口的位置（px）。 */
export function anchorTop(wrap: HTMLElement | null): number | null {
  return wrap ? composerAnchor(wrap).getBoundingClientRect().top : null;
}

/** 跟着一起平移的内容：消息列表（问候语）和输入区。 */
function shiftTargets(wrap: HTMLElement): HTMLElement[] {
  const anchor = composerAnchor(wrap);
  const list = anchor.previousElementSibling;
  return [list, anchor].filter((el): el is HTMLElement => el instanceof HTMLElement);
}

/** 输入区贴近滚动根顶部时的 scrollTop，不超过可滚范围。 */
export function revealScrollTarget(root: HTMLElement, wrap: HTMLElement): number {
  const offset =
    composerAnchor(wrap).getBoundingClientRect().top - root.getBoundingClientRect().top;
  const max = Math.max(0, root.scrollHeight - root.clientHeight);
  return Math.min(max, Math.max(0, root.scrollTop + offset - REVEAL_SCROLL_TOP_GAP_PX));
}

/** 把问候语和输入区从 offset（px）滑回原位。 */
export function animateShift(
  wrap: HTMLElement | null,
  offset: number,
  duration: number,
  easing: BezierPoints,
): void {
  if (!wrap || Math.abs(offset) < SHIFT_MIN_PX) return;
  for (const el of shiftTargets(wrap)) {
    if (!canAnimate(el)) continue;
    el.animate([{ transform: `translateY(${offset}px)` }, { transform: "none" }], {
      duration,
      easing: bezierCss(easing),
    });
  }
}

/** 展开：被盖住的卡片按阅读顺序错开，用弹簧从下面升上来，同时淡到 1。 */
export function animateRise(cards: HTMLElement[], reduced: boolean): void {
  cards.forEach((card, index) => {
    if (!canAnimate(card)) return;
    const fade = [{ opacity: FOLDED_CARD_OPACITY }, { opacity: 1 }];
    if (reduced) {
      card.animate(fade, { duration: REDUCED_FADE_MS, fill: "backwards" });
      return;
    }
    const delay = riseDelay(index);
    card.animate(riseKeyframes(), { duration: RISE_DURATION_MS, delay, fill: "backwards" });
    card.animate(fade, {
      duration: RISE_FADE_MS,
      delay,
      easing: bezierCss(EASE_STANDARD),
      fill: "backwards",
    });
  });
}

/** 收起：卡片一起下沉、变淡，不错开。 */
export function animateSink(cards: HTMLElement[], reduced: boolean): void {
  const to = reduced
    ? { opacity: FOLDED_CARD_OPACITY }
    : { opacity: FOLDED_CARD_OPACITY, transform: `translateY(${RISE_DISTANCE_PX}px)` };
  for (const card of cards) {
    if (!canAnimate(card)) continue;
    card.animate([{ opacity: 1, transform: "none" }, to], {
      duration: reduced ? REDUCED_FADE_MS : COLLAPSE_MS,
      easing: bezierCss(EASE_EMPHASIZED_ACCELERATE),
      fill: "forwards",
    });
  }
}

export function clearAnimations(cards: HTMLElement[]): void {
  for (const card of cards) card.getAnimations?.().forEach((a) => a.cancel());
}
