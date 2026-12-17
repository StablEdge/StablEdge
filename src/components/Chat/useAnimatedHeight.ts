import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * 让随内容自动增高的元素平滑过渡：观测 `contentRef` 的实际高度，写到外层 `frameRef`
 * 的显式 height 上，由外层的 `transition-[height]` 做动画（`auto` 高度本身无法过渡）。
 * 外层需 `overflow-hidden`；首次测量不做动画，避免挂载时从 0 展开。
 *
 * 保活的非活动对话整块 `display:none`，此时测得高度为 0：跳过不写，并把下一次可见
 * 时的测量当作“首次”直接定高。否则切回对话时外层会从 0 动画长到实际高度（输入框往上长一下）。
 */
export function useAnimatedHeight<T extends HTMLElement>(
  contentRef: RefObject<T | null>,
): RefObject<HTMLDivElement | null> {
  const frameRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const content = contentRef.current;
    const frame = frameRef.current;
    if (!content || !frame || typeof ResizeObserver === "undefined") return;
    let first = true;
    const apply = () => {
      if (content.getClientRects().length === 0) {
        // 未渲染（自身或祖先 display:none）：保留上次高度，重新可见时不做动画。
        first = true;
        return;
      }
      const height = `${content.offsetHeight}px`;
      if (frame.style.height === height) {
        first = false;
        return;
      }
      if (first) {
        const transition = frame.style.transition;
        frame.style.transition = "none";
        frame.style.height = height;
        void frame.offsetHeight;
        frame.style.transition = transition;
        first = false;
        return;
      }
      frame.style.height = height;
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(content);
    return () => observer.disconnect();
  }, [contentRef]);

  return frameRef;
}
