/**
 * 单轮内部的 part / Markdown 行窗口。
 *
 * 只对**正在流式**的轮次启用（流式结束后在卸载前保持窗口，避免结束瞬间整轮重排）。
 * 历史轮次一律完整渲染：阅读方向自上而下，隐藏开头会让导航定位后的回答无法阅读；
 * 而且交叉观察驱动的自动展开会在轮次挂载 / 滚动经过时连锁改变高度，
 * 让外层轮次窗口的滚动补偿失控（表现为整页乱跳、scrollHeight 反复膨胀收缩）。
 *
 * 上翻接近开头时分批补回，按原首行补偿。下滚遇到开头时只在正文露出前预取，
 * 按钮已进视口就留给用户点，不能让自动前插把刚读到的行反复推到屏幕下面。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CHAT_PART_WINDOW_BATCH,
  CHAT_PART_WINDOW_INITIAL,
  CHAT_PART_WINDOW_THRESHOLD,
  PART_EDGE_EPSILON_PX,
  PART_PREFETCH_ABOVE_PX,
} from "./constants";
import { chatTrace } from "./trace";
import { findScrollParent } from "../../../shared/dom/findScrollParent";
import { isReadingHistory } from "./readingPosition";
import { distanceFromBottom } from "../../../components/Chat/chatScrollLogic";

export interface PartRenderWindow {
  start: number;
  hasEarlier: boolean;
  /** 挂到轮次正文容器上，用于定位滚动容器。 */
  rootRef: React.RefObject<HTMLDivElement | null>;
  sentinelRef: React.RefObject<HTMLButtonElement | null>;
  loadEarlier: () => void;
  /** 一次放回全部（对话内查找定位到被裁掉的部分时用）；之后不再裁顶部。 */
  showAll: () => void;
}

interface PartWindowOptions {
  threshold?: number;
  initial?: number;
  batch?: number;
}

interface PendingAnchor {
  element: Element;
  top: number;
  scroller: HTMLElement;
  compensate: boolean;
}

export function usePartRenderWindow(
  turnId: string,
  partCount: number,
  isStreaming: boolean,
  options: PartWindowOptions = {},
): PartRenderWindow {
  const threshold = options.threshold ?? CHAT_PART_WINDOW_THRESHOLD;
  const initial = options.initial ?? CHAT_PART_WINDOW_INITIAL;
  const batch = options.batch ?? CHAT_PART_WINDOW_BATCH;
  const rootRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef<PendingAnchor | null>(null);
  const expandedRef = useRef(false);

  // 窗口是否启用：随 turn 重置，一旦进入流式即保持到卸载。
  const stickyRef = useRef({ turnId, windowed: isStreaming });
  if (stickyRef.current.turnId !== turnId) {
    stickyRef.current = { turnId, windowed: isStreaming };
  } else if (isStreaming) {
    stickyRef.current.windowed = true;
  }
  const windowed = stickyRef.current.windowed && partCount > threshold;

  const [start, setStart] = useState(() => (windowed ? Math.max(0, partCount - initial) : 0));

  useEffect(() => {
    expandedRef.current = false;
    pendingRef.current = null;
    setStart(windowed ? Math.max(0, partCount - initial) : 0);
    // turn 切换必须建立新的窗口；partCount 由下面的流式 effect 单独处理。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnId]);

  useEffect(() => {
    if (!isStreaming || !windowed || expandedRef.current) return;
    // 用户已上滚离开底部时不再裁掉顶部，否则正在阅读的内容会被抽走。
    const scroller = findScrollParent(rootRef.current);
    if (scroller && isReadingHistory(scroller)) return;
    if (scroller && distanceFromBottom(scroller) >= scroller.clientHeight) return;
    setStart((current) => Math.max(current, partCount - initial));
  }, [initial, isStreaming, partCount, windowed]);

  const loadEarlier = useCallback(() => {
    const sentinel = sentinelRef.current;
    const anchor = sentinel?.nextElementSibling ?? null;
    const scroller = findScrollParent(sentinel);
    if (sentinel && anchor && scroller) {
      const sentinelBottom = sentinel.getBoundingClientRect().bottom;
      const viewportTop = scroller.getBoundingClientRect().top;
      pendingRef.current = {
        element: anchor,
        top: anchor.getBoundingClientRect().top,
        scroller,
        compensate: sentinelBottom <= viewportTop + PART_EDGE_EPSILON_PX,
      };
    }
    expandedRef.current = true;
    setStart((current) => Math.max(0, current - batch));
  }, [batch]);

  const showAll = useCallback(() => {
    pendingRef.current = null;
    expandedRef.current = true;
    setStart(0);
  }, []);

  // 前插的 part 挂载后、paint 前，把锚点行拉回原位。
  useLayoutEffect(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending?.compensate || !pending.scroller.contains(pending.element)) return;
    const delta = pending.element.getBoundingClientRect().top - pending.top;
    if (Math.abs(delta) < PART_EDGE_EPSILON_PX) return;
    const before = pending.scroller.scrollTop;
    pending.scroller.scrollTop += delta;
    chatTrace("part.compensate", {
      turnId,
      start,
      delta: Math.round(delta),
      before: Math.round(before),
      after: Math.round(pending.scroller.scrollTop),
    });
  }, [start, turnId]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !windowed || start === 0) return;
    const root = findScrollParent(sentinel);
    if (!root) return;
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || !entries.some((entry) => entry.isIntersecting)) return;
        // 交叉通知可能晚于滚动或卸载。重新量真实容器，不能按上帧的方向猜。
        if (sentinelRef.current !== sentinel || !root.clientHeight) return;
        const edge = sentinel.getBoundingClientRect();
        const viewport = root.getBoundingClientRect();
        if (edge.bottom < viewport.top - PART_PREFETCH_ABOVE_PX) return;
        if (edge.top > viewport.bottom + root.clientHeight) return;
        if (edge.bottom <= viewport.top + PART_EDGE_EPSILON_PX) {
          loadEarlier();
        } else if (edge.top >= viewport.bottom && start <= initial) {
          // 下滚时只在正文露出前预取，最多再放一个初始窗口。与手动展开不同，
          // 预取不永久关闭裁剪；回底继续出字时仍可恢复尾窗。
          setStart(0);
        }
      },
      { root, rootMargin: `${PART_PREFETCH_ABOVE_PX}px 0px ${root.clientHeight}px` },
    );
    observer.observe(sentinel);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [initial, loadEarlier, start, windowed]);

  const effectiveStart = windowed ? start : 0;
  return {
    start: effectiveStart,
    hasEarlier: effectiveStart > 0,
    rootRef,
    sentinelRef,
    loadEarlier,
    showAll,
  };
}
