/**
 * 元素是否处于滚动容器视口附近（视口本身加上下各一个视口的预留带）。
 *
 * 供对话里的重型子视图（Monaco 迷你 diff 等）按需创建：进入预留带才创建实例，离开预留带
 * 即释放，视口内永远是已就绪的实例。一页历史里可能有上百张文件编辑卡，全部同步创建
 * Monaco 会让切换标签 / 首屏挂载停顿数秒，且离屏实例只吃内存不产出像素。
 *
 * 找不到可滚动祖先（独立渲染 / 测试环境）时视为始终在附近。
 */
import { useEffect, useState } from "react";
import { findScrollParent } from "../../../shared/dom/findScrollParent";

/** 预留带：上下各一个视口。滚动进入预留带即开始创建，到达视口时通常已就绪。 */
export const NEAR_VIEWPORT_ROOT_MARGIN = "100% 0px 100% 0px";

/**
 * 传元素而非 ref：被观察的节点可能在首次渲染之后才出现（流式 tool_delta 先有卡头、
 * 后有 diff），用 callback ref 交进来才能在节点真正挂上时重新观察。
 */
export function useNearViewport(element: HTMLElement | null): boolean {
  const [near, setNear] = useState(false);

  useEffect(() => {
    if (!element) return;
    const root = findScrollParent(element);
    if (!root) {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const latest = entries[entries.length - 1];
        if (latest) setNear(latest.isIntersecting);
      },
      { root, rootMargin: NEAR_VIEWPORT_ROOT_MARGIN },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return near;
}
