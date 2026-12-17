import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { COMPOSER_INSET_VAR } from "../useFloatingComposer";
import {
  NAV_EDGE_GAP,
  NAV_PADDING_BLOCK,
  NAV_ROW_GAP,
  NAV_TOP_RESERVE_VAR,
  computeNavMaxHeight,
  computeNavPopoverPlacement,
  computeOpenScrollTop,
  computeRevealScrollTop,
  fitNavHeightToRows,
  type NavInsets,
} from "./navPlacement";
import { navWatchdog } from "./navWatchdog";
import { NAV_WATCHDOG_POINT } from "./navWatchdogConstants";
import { pinnedScrollTop } from "./navRowLayout";
import type { NavToggleAnchor } from "./useGroupToggleAnchor";

export const QUESTION_NAV_ITEM_SELECTOR = "[data-testid='question-nav-item']";
const NAV_DIRECTION_ATTR = "data-placement";

function cssPx(style: CSSStyleDeclaration, name: string): number {
  return Number.parseFloat(style.getPropertyValue(name)) || 0;
}

/** 让位高度来自 CSS 变量：顶部是产物入口 / 小窗，底部是悬浮输入框的实测高度。 */
function readInsets(nav: HTMLElement): NavInsets {
  const style = getComputedStyle(nav);
  return { top: cssPx(style, NAV_TOP_RESERVE_VAR), bottom: cssPx(style, COMPOSER_INSET_VAR) };
}

/** 导航的直接子元素就是一行（普通行 / 来源行 / 模型分隔行），逐行取实测高度。 */
function measureRowHeights(nav: HTMLElement): number[] {
  return Array.from(nav.children, (row) => (row as HTMLElement).offsetHeight);
}

/**
 * 虚拟列表给出的行几何：DOM 里只有可视窗口的行，量高与 reveal 都按它算，不读 DOM 行。
 * 不传时（未虚拟化的调用方）退回逐行实测。
 */
export interface NavRowGeometry {
  /** 全部行（含窗口外）的高度，自上而下。 */
  rowHeights: readonly number[];
  /** 第 idx 条问题所在行的顶边与高度（滚动坐标）。 */
  itemBox: (idx: number) => { top: number; height: number } | null;
  /** 全部行加上下内边距的总高（与 scrollHeight 一致）。 */
  contentHeight: number;
  /** reveal 的滚动交给虚拟窗口：先渲染目标行再设 scrollTop（见 useNavVirtualRows.scrollTo）。 */
  scrollTo: (top: number) => void;
  /** 组行（按组首问题 id）的顶边；组展开 / 收起后钉住被点的组行时用。 */
  groupTop?: (groupId: string) => number | null;
}

/**
 * follow：打开状态下当前项随对话滚动变化，贴边最小滚动；
 * open：首次挂载、悬停进入、从隐藏 / 0 尺寸恢复可见，居中对准（已完整可见不动、末项到底）。
 */
const REVEAL_MODE = { FOLLOW: "follow", OPEN: "open" } as const;
type RevealMode = (typeof REVEAL_MODE)[keyof typeof REVEAL_MODE];

/** 当前问题滚出导航可视区时，只滚导航自身把它带回来（不用 scrollIntoView，免得连带滚动对话）。 */
export function revealActiveItem(nav: HTMLElement, activeIdx: number): void {
  const item = nav.querySelectorAll<HTMLElement>(QUESTION_NAV_ITEM_SELECTOR)[activeIdx];
  if (!item) return;
  const next = computeRevealScrollTop({
    itemTop: item.offsetTop,
    itemHeight: item.offsetHeight,
    scrollTop: nav.scrollTop,
    clientHeight: nav.clientHeight,
  });
  if (next !== null) nav.scrollTop = next;
}

/** 导航隐藏（祖先 display:none）时不量不摆：读到的尺寸全是 0。不支持 checkVisibility 时视为可见。 */
function navHidden(nav: HTMLElement): boolean {
  return typeof nav.checkVisibility === "function" && !nav.checkVisibility();
}

/**
 * 按行几何 reveal：位置来自前缀和，当前行不在 DOM 里也能滚到。导航未排版（高 0）时不动、
 * 返回 false，由调用方挂起到可见时再补。
 */
function revealByGeometry(
  nav: HTMLElement,
  activeIdx: number,
  geometry: NavRowGeometry,
  mode: RevealMode,
): boolean {
  const clientHeight = nav.clientHeight;
  if (clientHeight <= 0 || navHidden(nav)) return false;
  const box = geometry.itemBox(activeIdx);
  const scrollTop = nav.scrollTop;
  let next: number | null = null;
  if (mode === REVEAL_MODE.OPEN) {
    next = computeOpenScrollTop({
      item: box,
      scrollTop,
      clientHeight,
      contentHeight: geometry.contentHeight,
    });
  } else if (box) {
    next = computeRevealScrollTop({
      itemTop: box.top,
      itemHeight: box.height,
      scrollTop,
      clientHeight,
    });
  }
  if (next !== null) geometry.scrollTo(next);
  return true;
}

/**
 * 按对话区实测 rect 摆放导航：高度封顶到可用带，超出部分在导航内滚动；悬停进入对话区时
 * 重算一次（输入框高度只写在 CSS 变量上，没有可观察的尺寸事件），并把当前问题滚到可见。
 *
 * 当前项随对话滚动频繁变化：变化时只做 reveal，不重新量行高、不重建监听。量高与摆放只在
 * `rows` 换新（行数、行的种类或模型分隔行变了；调用方传内容不变就保持引用的问题列表）、
 * 容器尺寸变化、窗口缩放与悬停进入时跑。传了 `geometry` 时它就是行的标识（随行布局换新）。
 *
 * 传了 `geometry` 时：首次挂载、悬停进入与从隐藏恢复可见按 open 居中对准当前项，其余按 follow
 * 贴边；隐藏（切 tab 的 display:none）期间不量不摆、reveal 挂起，可见后的第一次尺寸变化或悬停
 * 按那时的当前项补一次。所有入口都是一次性的有界计算，不在回调里循环重试。
 *
 * 传了 `toggleAnchorRef` 时：行布局因用户点组行展开 / 收起而换新的那一次，钉住被点的组行、跳过
 * follow，不把导航拽回远处的当前项；之后当前项再变化照常 follow。
 */
export function useNavPlacement(
  navRef: React.RefObject<HTMLDivElement | null>,
  activeIdx: number,
  rows: unknown,
  geometry?: NavRowGeometry,
  toggleAnchorRef?: React.RefObject<NavToggleAnchor | null>,
): void {
  const activeIdxRef = useRef(activeIdx);
  const geometryRef = useRef(geometry);
  /** 下一次 reveal 按 open 对准：首次挂载，或隐藏期间有 reveal 没做成（可见时补一次）。 */
  const pendingOpenRef = useRef(true);
  const rowsKey = geometry ?? rows;
  const place = useCallback(() => {
    const nav = navRef.current;
    const container = nav?.offsetParent ?? nav?.parentElement;
    if (!nav || !container || navHidden(nav)) return;
    const containerRect = container.getBoundingClientRect();
    const viewport = { height: window.innerHeight };
    const insets = readInsets(nav);
    // 锚点是对话区扣掉让位后的整段（不与视口相交），面板默认在它中间，与原 CSS 居中一致；
    // 对话区被窗口裁掉一截时中线偏出可视段，由翻转逻辑把面板往可见的一侧展开。
    const anchor = {
      top: containerRect.top + insets.top + NAV_EDGE_GAP,
      bottom: containerRect.bottom - insets.bottom - NAV_EDGE_GAP,
    };
    const chrome = nav.offsetHeight - nav.clientHeight;
    // frame = 上下内边距 + 上下边框：内边距由吸顶 / 吸底伪元素加一道行间距组成（见 index.css），
    // 不在 children 里，chrome 只剩边框。
    const frame = NAV_PADDING_BLOCK * 2 + chrome;
    // 高度只取整行：从底部往上累加实测行高，分隔行比普通行矮，不能按固定行高乘行数。
    const fittedHeight = fitNavHeightToRows({
      rowHeights: geometryRef.current?.rowHeights ?? measureRowHeights(nav),
      maxHeight: computeNavMaxHeight(containerRect, viewport, insets),
      frame,
      rowGap: NAV_ROW_GAP,
    });
    const placement = computeNavPopoverPlacement(anchor, containerRect, viewport, {
      contentHeight: fittedHeight,
      insets,
    });
    nav.style.top = `${placement.top}px`;
    // max-height 仍是可用带上限；height 是整行贴合后的高度（border-box，含内边距与边框）。
    nav.style.maxHeight = `${placement.maxHeight}px`;
    nav.style.height = `${Math.min(fittedHeight, placement.maxHeight)}px`;
    nav.setAttribute(NAV_DIRECTION_ATTR, placement.direction);
  }, [navRef]);

  // 未虚拟化的调用方走旧路径（逐行实测、贴边 reveal），没有 open / 挂起。一律读 ref 里的最新当前项。
  const reveal = useCallback(
    (mode: RevealMode) => {
      const nav = navRef.current;
      if (!nav || !navWatchdog.guard(NAV_WATCHDOG_POINT.REVEAL)) return;
      const current = geometryRef.current;
      if (!current) {
        revealActiveItem(nav, activeIdxRef.current);
        return;
      }
      const effective = pendingOpenRef.current ? REVEAL_MODE.OPEN : mode;
      pendingOpenRef.current = !revealByGeometry(nav, activeIdxRef.current, current, effective);
    },
    [navRef],
  );

  /** 消费组行展开 / 收起的锚点：钉住那一行并返回 true（本次不再 reveal）。 */
  const pinToggledGroup = useCallback((): boolean => {
    const anchor = toggleAnchorRef?.current;
    if (!toggleAnchorRef || !anchor) return false;
    toggleAnchorRef.current = null;
    const nav = navRef.current;
    const current = geometryRef.current;
    const top = current?.groupTop?.(anchor.groupId) ?? null;
    if (!nav || !current || top === null) return false;
    const next = pinnedScrollTop(top, anchor.viewTop, current.contentHeight, nav.clientHeight);
    if (next !== nav.scrollTop) current.scrollTo(next);
    return true;
  }, [navRef, toggleAnchorRef]);

  // 两个 layout effect 按声明顺序跑：行变化时先摆好高度，再按新高度把当前项滚进可视区。
  useLayoutEffect(() => {
    geometryRef.current = geometry;
    place();
  }, [geometry, place, rowsKey]);

  useLayoutEffect(() => {
    activeIdxRef.current = activeIdx;
    if (pinToggledGroup()) return;
    reveal(REVEAL_MODE.FOLLOW);
  }, [activeIdx, pinToggledGroup, reveal, rowsKey]);

  // 尺寸变化（含切 tab 回来、窗口缩放 / 换 DPI）只重摆一次；有挂起的 reveal 时补一次。
  useEffect(() => {
    const nav = navRef.current;
    const container = nav?.parentElement;
    if (!nav || !container) return;
    const onEnter = () => {
      place();
      reveal(REVEAL_MODE.OPEN);
    };
    const onResize = () => {
      place();
      if (!geometryRef.current) return;
      // 变成隐藏 / 0 尺寸：记下「恢复可见时按 open 对准」；恢复可见的那次尺寸变化补上。
      if (nav.clientHeight <= 0 || navHidden(nav)) pendingOpenRef.current = true;
      else if (pendingOpenRef.current) reveal(REVEAL_MODE.OPEN);
    };
    container.addEventListener("mouseenter", onEnter);
    window.addEventListener("resize", onResize);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    observer?.observe(container);
    return () => {
      container.removeEventListener("mouseenter", onEnter);
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [navRef, place, reveal]);
}
