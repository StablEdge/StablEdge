import { useLayoutEffect, useState, type RefObject } from "react";

import { ACCOUNT_MENU_SCROLL_EDGE_EPSILON_PX } from "./constants";

export interface ScrollEdges {
  /** 上方还有被卷走的内容（未滚到顶）。 */
  canScrollUp: boolean;
  /** 下方还有没露出的内容（未滚到底）。 */
  canScrollDown: boolean;
}

const NO_SCROLL: ScrollEdges = { canScrollUp: false, canScrollDown: false };

type ScrollMetrics = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;

export function readScrollEdges({
  scrollTop,
  scrollHeight,
  clientHeight,
}: ScrollMetrics): ScrollEdges {
  return {
    canScrollUp: scrollTop > ACCOUNT_MENU_SCROLL_EDGE_EPSILON_PX,
    canScrollDown: scrollTop + clientHeight < scrollHeight - ACCOUNT_MENU_SCROLL_EDGE_EPSILON_PX,
  };
}

/**
 * 跟踪滚动容器是否还能往上 / 往下滚，用来决定哪一侧挂渐隐遮罩。
 * 滚动、容器尺寸变化（窗口缩放）和内容尺寸变化（额度刷新后模型变多）都会重新判断。
 */
export function useScrollEdges(
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>(NO_SCROLL);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const update = () => {
      const next = readScrollEdges(scroller);
      setEdges((prev) =>
        prev.canScrollUp === next.canScrollUp && prev.canScrollDown === next.canScrollDown
          ? prev
          : next,
      );
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(scroller);
    if (contentRef.current) observer?.observe(contentRef.current);
    return () => {
      scroller.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [scrollRef, contentRef]);

  return edges;
}
