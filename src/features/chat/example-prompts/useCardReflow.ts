/**
 * 藏掉一张卡：先缩小淡出，再让其余卡片从旧位置滑到新位置（FLIP）。
 * 待办摞展开 / 收起不退场，只让其余卡片让位 / 归位（reflow）。
 * 减少动态效果时不缩放不位移，只淡出。
 */
import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { EXAMPLE_CARD_KEY_ATTR } from "./constants";
import { canAnimate, reduceExampleMotion } from "./exampleMotion";
import {
  CARD_EXIT_MS,
  CARD_EXIT_SCALE,
  CARD_REFLOW_MS,
  EASE_EMPHASIZED_ACCELERATE,
  EASE_STANDARD,
  REDUCED_FADE_MS,
  bezierCss,
} from "./motionConstants";

/** 位移小于这个值（px）就不补动画，免得亚像素抖一下。 */
const REFLOW_MIN_DELTA_PX = 0.5;

function cardsByKey(container: HTMLElement | null): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>();
  container?.querySelectorAll<HTMLElement>(`[${EXAMPLE_CARD_KEY_ATTR}]`).forEach((el) => {
    const key = el.getAttribute(EXAMPLE_CARD_KEY_ATTR);
    if (key) map.set(key, el);
  });
  return map;
}

/** 动画播完或被取消都算结束。 */
const settled = (): void => undefined;

/** 卡片退场；没有 Web Animations 时立即完成。 */
export function exitCard(el: HTMLElement | undefined): Promise<void> {
  if (!canAnimate(el ?? null) || !el) return Promise.resolve();
  const reduced = reduceExampleMotion();
  const to = reduced ? { opacity: 0 } : { opacity: 0, transform: `scale(${CARD_EXIT_SCALE})` };
  const animation = el.animate([{ opacity: 1, transform: "none" }, to], {
    duration: reduced ? REDUCED_FADE_MS : CARD_EXIT_MS,
    easing: bezierCss(EASE_EMPHASIZED_ACCELERATE),
    fill: "forwards",
  });
  return animation.finished.then(settled, settled);
}

export interface CardReflow {
  /** 播完退场后记下其余卡的位置，再调 commit 改数据；下一次渲染提交后按位置差补位。 */
  removeCard: (key: string, commit: () => void) => Promise<void>;
  /** 不退场：记下所有卡的位置、调 commit，下一次渲染后按位置差滑过去。 */
  reflow: (commit: () => void) => void;
}

export function useCardReflow(containerRef: RefObject<HTMLElement | null>): CardReflow {
  const before = useRef<Map<string, DOMRect> | null>(null);

  useLayoutEffect(() => {
    const snapshot = before.current;
    if (!snapshot) return;
    before.current = null;
    if (reduceExampleMotion()) return;
    cardsByKey(containerRef.current).forEach((el, key) => {
      const old = snapshot.get(key);
      if (!old || !canAnimate(el)) return;
      const now = el.getBoundingClientRect();
      const dx = old.left - now.left;
      const dy = old.top - now.top;
      if (Math.abs(dx) < REFLOW_MIN_DELTA_PX && Math.abs(dy) < REFLOW_MIN_DELTA_PX) return;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
        duration: CARD_REFLOW_MS,
        easing: bezierCss(EASE_STANDARD),
      });
    });
  });

  const snapshot = useCallback(
    (skip: string | null) => {
      const rects = new Map<string, DOMRect>();
      cardsByKey(containerRef.current).forEach((el, k) => {
        if (k !== skip) rects.set(k, el.getBoundingClientRect());
      });
      before.current = rects;
    },
    [containerRef],
  );
  const removeCard = useCallback(
    async (key: string, commit: () => void) => {
      await exitCard(cardsByKey(containerRef.current).get(key));
      snapshot(key);
      commit();
    },
    [containerRef, snapshot],
  );
  const reflow = useCallback(
    (commit: () => void) => {
      snapshot(null);
      commit();
    },
    [snapshot],
  );
  return useMemo(() => ({ removeCard, reflow }), [removeCard, reflow]);
}
