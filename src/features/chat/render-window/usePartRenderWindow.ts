/**
 * 单轮内部的 part / Markdown 行窗口。
 *
 * 只对**正在流式**的轮次启用（流式结束后在卸载前保持窗口，避免结束瞬间整轮重排）。
 * 历史轮次一律完整渲染：阅读方向自上而下，隐藏开头会让导航定位后的回答无法阅读；
 * 而且交叉观察驱动的自动展开会在轮次挂载 / 滚动经过时连锁改变高度，
 * 让外层轮次窗口的滚动补偿失控（表现为整页乱跳、scrollHeight 反复膨胀收缩）。
 *
 * 向前展开时由本 hook 自行补偿 scrollTop：哨兵在视口上方（用户上滚读到窗口顶部）
 * 则锚定其下第一行保持不动；哨兵本身可见（定位到轮次开头）则让内容自然向下展开。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CHAT_PART_WINDOW_BATCH,
  CHAT_PART_WINDOW_INITIAL,
  CHAT_PART_WINDOW_THRESHOLD,
} from "./constants";
import { chatTrace } from "./trace";
import { findScrollParent } from "../../../shared/dom/findScrollParent";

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

function nearBottom(scroller: HTMLElement | null): boolean {
  if (!scroller) return true;
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < scroller.clientHeight;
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
    setStart(windowed ? Math.max(0, partCount - initial) : 0);
    // turn 切换必须建立新的窗口；partCount 由下面的流式 effect 单独处理。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnId]);

  useEffect(() => {
    if (!isStreaming || !windowed || expandedRef.current) return;
    // 用户已上滚离开底部时不再裁掉顶部，否则正在阅读的内容会被抽走。
    if (!nearBottom(findScrollParent(rootRef.current))) return;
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
        compensate: sentinelBottom <= viewportTop + 1,
      };
    }
    expandedRef.current = true;
    setStart((current) => Math.max(0, current - batch));
  }, [batch]);

  const showAll = useCallback(() => {
    expandedRef.current = true;
    setStart(0);
  }, []);

  // 前插的 part 挂载后、paint 前，把锚点行拉回原位。
  useLayoutEffect(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending?.compensate) return;
    const delta = pending.element.getBoundingClientRect().top - pending.top;
    if (Math.abs(delta) < 1) return;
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
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadEarlier();
      },
      { rootMargin: "40px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadEarlier, start, windowed]);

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
