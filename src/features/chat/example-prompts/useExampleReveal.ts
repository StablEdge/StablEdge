/**
 * 下滑展开 / 回顶收起（方案 §12）。
 *
 * 折叠时第一排下面只露一截、盖着渐进模糊。展开时卡片区挂上 EXAMPLE_REVEAL_ATTR，对话视图根节点
 * 因此变成可滚动（见 exampleCards.css）；页面滑到输入框贴近顶部，卡片按弹簧错开升起。
 * 滚回顶部再收起。
 *
 * 触发：滚轮 / 触控板下滑、拖滚动条、↓ / PageDown / End / 空格、点「还有 N 张」、
 * Tab 进被盖住的卡片。展开、收起的过程中吞掉滚轮，免得和浏览器的平滑滚动打架。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  clamp01,
  cubicBezier,
  reduceExampleMotion,
  runTimeline,
  type Timeline,
} from "./exampleMotion";
import {
  COLLAPSE_MS,
  EASE_EMPHASIZED_ACCELERATE,
  EASE_EMPHASIZED_DECELERATE,
  EASE_STANDARD,
  FOG_FADE_MS,
  REDUCED_FADE_MS,
  REVEAL_KEYS,
  REVEAL_SCROLL_MS,
  SCROLL_TOP_EPSILON_PX,
} from "./motionConstants";
import {
  anchorTop,
  animateRise,
  animateShift,
  animateSink,
  cardsIn,
  clearAnimations,
  revealScrollTarget,
  scrollRootOf,
} from "./revealDom";

export type RevealMode = "collapsed" | "revealing" | "revealed" | "collapsing";

const easeStandard = cubicBezier(EASE_STANDARD);
const easeExit = cubicBezier(EASE_EMPHASIZED_ACCELERATE);

/** 滚轮落在这些地方时不接管（输入框、下拉、菜单自己会滚）。 */
const SELF_SCROLLING_SELECTOR =
  '[contenteditable="true"], textarea, [role="listbox"], [role="menu"], [role="dialog"]';
/** 焦点在这些控件上时，方向键 / 空格归控件自己。 */
const INTERACTIVE_SELECTOR =
  'input, textarea, select, button, a, [contenteditable="true"], [role="button"], [role="menuitem"], [role="option"]';

export interface ExampleRevealRefs {
  wrapRef: RefObject<HTMLElement | null>;
  restRef: RefObject<HTMLElement | null>;
  fogRef: RefObject<HTMLElement | null>;
}

/** enabled：这一档能折叠、并且第一排下面确实有卡。 */
export function useExampleReveal(
  { wrapRef, restRef, fogRef }: ExampleRevealRefs,
  enabled: boolean,
) {
  const [mode, setMode] = useState<RevealMode>("collapsed");
  const modeRef = useRef(mode);
  useLayoutEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  const timeline = useRef<Timeline | null>(null);
  /** 布局变化前输入区的顶边，用来把「一跳」补成连续位移。 */
  const topBefore = useRef<number | null>(null);

  const reveal = useCallback(() => {
    if (!enabled || modeRef.current !== "collapsed") return;
    topBefore.current = anchorTop(wrapRef.current);
    setMode("revealing");
  }, [enabled, wrapRef]);
  const collapse = useCallback(() => {
    if (modeRef.current === "revealed") setMode("collapsing");
  }, []);

  // 没有可展开的卡了（藏到只剩一排、关了「显示更多」）：直接回到折叠态。
  useEffect(() => {
    if (!enabled) setMode("collapsed");
  }, [enabled]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const root = scrollRootOf(wrap);
    const cards = cardsIn(restRef.current);
    const fog = fogRef.current;
    const reduced = reduceExampleMotion();
    const before = topBefore.current;
    topBefore.current = null;

    if (mode === "collapsed") {
      // 下沉动画停在终点等这一帧：折叠样式已经生效再清掉，卡片不会闪回原位。
      clearAnimations(cards);
      // 收起后输入区回到居中位置：从刚才的位置滑回去。
      const after = anchorTop(wrap);
      if (before !== null && after !== null && !reduced) {
        animateShift(wrap, before - after, COLLAPSE_MS, EASE_STANDARD);
      }
      return;
    }
    if (mode === "revealing") {
      if (root && wrap) {
        root.scrollTop = revealScrollTarget(root, wrap);
        const after = anchorTop(wrap);
        if (before !== null && after !== null && !reduced) {
          animateShift(wrap, before - after, REVEAL_SCROLL_MS, EASE_EMPHASIZED_DECELERATE);
        }
      }
      animateRise(cards, reduced);
      const duration = reduced ? REDUCED_FADE_MS : REVEAL_SCROLL_MS;
      timeline.current = runTimeline(
        duration,
        (p) => {
          const fogP = reduced ? p : easeStandard(clamp01((p * duration) / FOG_FADE_MS));
          if (fog) fog.style.opacity = String(1 - fogP);
        },
        () => setMode("revealed"),
      );
    } else if (mode === "collapsing") {
      animateSink(cards, reduced);
      timeline.current = runTimeline(
        reduced ? REDUCED_FADE_MS : COLLAPSE_MS,
        (p) => {
          if (fog) fog.style.opacity = String(reduced ? p : easeExit(p));
        },
        () => {
          topBefore.current = anchorTop(wrapRef.current);
          setMode("collapsed");
        },
      );
    }
    return () => timeline.current?.cancel();
  }, [mode, wrapRef, restRef, fogRef]);

  useEffect(() => {
    const root = scrollRootOf(wrapRef.current);
    if (!root || !enabled) return;
    const busy = () => modeRef.current === "revealing" || modeRef.current === "collapsing";
    const atTop = () => root.scrollTop <= SCROLL_TOP_EPSILON_PX;
    const onWheel = (event: WheelEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(SELF_SCROLLING_SELECTOR)) return;
      if (busy()) {
        event.preventDefault();
      } else if (modeRef.current === "collapsed" && event.deltaY > 0) {
        event.preventDefault();
        reveal();
      } else if (modeRef.current === "revealed" && event.deltaY < 0 && atTop()) {
        collapse();
      }
    };
    const onScroll = () => {
      if (modeRef.current === "collapsed" && !atTop()) reveal();
      else if (modeRef.current === "revealed" && atTop()) collapse();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (modeRef.current !== "collapsed" || !REVEAL_KEYS.has(event.key)) return;
      const target = event.target as Element | null;
      if (target?.closest?.(INTERACTIVE_SELECTOR)) return;
      event.preventDefault();
      reveal();
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    root.addEventListener("scroll", onScroll, { passive: true });
    root.addEventListener("keydown", onKeyDown);
    return () => {
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("keydown", onKeyDown);
    };
  }, [wrapRef, enabled, reveal, collapse]);

  return { mode, reveal, folded: enabled && mode === "collapsed" };
}
