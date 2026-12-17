import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { NAV_MAX_HEIGHT } from "./navPlacement";
import {
  computeNavWindow,
  navSpacers,
  navWindowCovers,
  type NavRowLayout,
  type NavWindow,
} from "./navRowLayout";
import { NAV_VIRTUAL_OVERSCAN_ROWS } from "./navVirtualConstants";
import { navWatchdog } from "./navWatchdog";
import { NAV_WATCHDOG_COUNTER, NAV_WATCHDOG_POINT } from "./navWatchdogConstants";

export interface NavVirtualRows extends NavWindow {
  /** 窗口之前 / 之后的占位高度（px），为 0 时不渲染占位块。 */
  before: number;
  after: number;
  /** 导航 scrollTop 变了（滚动事件或程序化 reveal）时调用，引用恒定。 */
  syncScrollTop: (scrollTop: number) => void;
  /**
   * 程序化滚到 `top`，引用恒定。目标不在当前窗口里时先渲染目标窗口、提交后再设 scrollTop：
   * 滚过去的那一帧目标行已在 DOM 里，不先露一帧空白占位，也不依赖滚动事件再换窗口。
   */
  scrollTo: (top: number) => void;
}

/**
 * 导航的可视窗口：只渲染与可视区相交的行再加上下 overscan 行，DOM 行数与问题总数无关。
 *
 * 可视区高度一律按 NAV_MAX_HEIGHT 算（导航高度封顶于此），不读 clientHeight：面板高度随
 * 摆放变化时窗口不用跟着重算，未排版（jsdom / 隐藏）时也有确定的窗口。state 只存窗口，
 * 窗口没变时不调 setState（而不是返回同一对象）：挂载时 layout effect 里排队的空更新会让
 * 下一次更新多跑一遍导航函数。
 *
 * 行布局换新（问题列表变了、组展开 / 收起）的那一遍直接按最近一次同步的 scrollTop 现算
 * 窗口，不拿旧布局的窗口先渲一遍：否则行数变多时窗口尾部的行会先被卸载、layout effect
 * 里再挂回来。导航隐藏（切 tab 的 display:none）时 scrollTop 读得 0，浏览器却保留原位置：
 * 这时沿用最近一次同步的值，不把窗口重置到顶部。
 */
export function useNavVirtualRows(
  navRef: React.RefObject<HTMLElement | null>,
  layout: NavRowLayout,
): NavVirtualRows {
  const layoutRef = useRef(layout);
  const scrollTopRef = useRef(0);
  const [stored, setStored] = useState(() => windowFor(layout, 0));
  const shown = stored.layout === layout ? stored : windowFor(layout, scrollTopRef.current);
  const shownRef = useRef<NavWindow>(shown);
  /** scrollTo 已换窗口、等提交后再写的 scrollTop；落地前的 scroll 事件不改窗口。 */
  const pendingTopRef = useRef<number | null>(null);

  // 须在下面的同步之前：同步拿它比较「这一遍实际渲染的窗口」。
  useLayoutEffect(() => {
    shownRef.current = shown;
  });

  const syncScrollTop = useCallback((scrollTop: number) => {
    navWatchdog.count(NAV_WATCHDOG_COUNTER.SYNC);
    if (pendingTopRef.current !== null) return;
    scrollTopRef.current = scrollTop;
    const next = windowFor(layoutRef.current, scrollTop);
    const prev = shownRef.current;
    if (prev.start === next.start && prev.end === next.end) return;
    if (!navWatchdog.guard(NAV_WATCHDOG_POINT.SET_STORED)) return;
    shownRef.current = next;
    setStored(next);
  }, []);

  // 布局换新后按实际 scrollTop 校一次（浏览器可能因内容变矮夹紧了它）。须在
  // useNavPlacement 之前声明，它的 reveal 随后若改了 scrollTop 会再同步一次。
  useLayoutEffect(() => {
    layoutRef.current = layout;
    syncScrollTop(laidOutScrollTop(navRef.current, scrollTopRef.current));
  }, [layout, navRef, syncScrollTop]);

  // 目标窗口提交后只写一次 scrollTop，再按实际值（可能被夹到 maxScroll）同步一次，不重试。
  useLayoutEffect(() => {
    const top = pendingTopRef.current;
    if (top === null) return;
    pendingTopRef.current = null;
    const nav = navRef.current;
    if (!nav) return;
    nav.scrollTop = top;
    syncScrollTop(laidOutScrollTop(nav, top));
  });

  const scrollTo = useCallback(
    (top: number) => {
      const nav = navRef.current;
      if (!nav || !navWatchdog.guard(NAV_WATCHDOG_POINT.SCROLL_TO)) return;
      const current = shownRef.current;
      const next = windowFor(layoutRef.current, top);
      const covered =
        navWindowCovers(layoutRef.current, current, top, NAV_MAX_HEIGHT) ||
        (current.start === next.start && current.end === next.end);
      if (covered && pendingTopRef.current === null) {
        nav.scrollTop = top;
        syncScrollTop(laidOutScrollTop(nav, top));
        return;
      }
      pendingTopRef.current = top;
      scrollTopRef.current = top;
      shownRef.current = next;
      setStored(next);
    },
    [navRef, syncScrollTop],
  );

  return { ...navSpacers(layout, shown), syncScrollTop, scrollTo };
}

interface LaidOutWindow extends NavWindow {
  /** 算这个窗口时的行布局：与当前布局不同即已过期。 */
  layout: NavRowLayout;
}

/** 导航已排版时取实际 scrollTop；隐藏 / 未排版（clientHeight 为 0）时读数不可信，用 fallback。 */
function laidOutScrollTop(nav: HTMLElement | null, fallback: number): number {
  return nav && nav.clientHeight > 0 ? nav.scrollTop : fallback;
}

function windowFor(layout: NavRowLayout, scrollTop: number): LaidOutWindow {
  const range = computeNavWindow(layout, scrollTop, NAV_MAX_HEIGHT, NAV_VIRTUAL_OVERSCAN_ROWS);
  return { layout, ...range };
}
