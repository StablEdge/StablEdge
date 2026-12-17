/**
 * 长列表分批挂载：先渲染前 `batch` 项，末尾哨兵进入滚动容器视口附近时再追加一批。
 *
 * 只控制"挂载多少"，已挂载的项滚出视口也不卸载：列表项可能自带本地状态（目录的展开态、
 * 懒加载的子项），卸载会丢状态。目的是展开上万项的目录 / 列表时首帧只付一批的代价。
 *
 * 不支持 IntersectionObserver 或找不到滚动容器时（测试环境）一次性全量渲染。
 */
import { useEffect, useState } from "react";
import { findScrollParent } from "../dom/findScrollParent";

export const INCREMENTAL_RENDER_BATCH = 200;
/** 预留带：哨兵距视口一屏以内就追加，滚到底时下一批通常已就绪。 */
const PREFETCH_ROOT_MARGIN = "100% 0px 100% 0px";

export interface IncrementalRenderOptions {
  batch?: number;
  /** 必须挂载的下标（如定位目标所在项）；-1 表示无。 */
  mustInclude?: number;
}

export interface IncrementalRender<T> {
  visible: readonly T[];
  hasMore: boolean;
  /** 挂到列表末尾的哨兵元素上；`hasMore` 为 false 时不必渲染哨兵。 */
  sentinelRef: (element: HTMLElement | null) => void;
}

export function useIncrementalRender<T>(
  items: readonly T[],
  { batch = INCREMENTAL_RENDER_BATCH, mustInclude = -1 }: IncrementalRenderOptions = {},
): IncrementalRender<T> {
  const [limit, setLimit] = useState(batch);
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const count = Math.max(limit, mustInclude + 1);
  const hasMore = count < items.length;

  useEffect(() => {
    if (!hasMore || !sentinel) return;
    const root = findScrollParent(sentinel);
    if (!root || typeof IntersectionObserver === "undefined") {
      setLimit(Number.POSITIVE_INFINITY);
      return;
    }
    // 每次 count 变化都重建观察者：新观察者会先回报一次当前状态。追加一批后哨兵仍在预留带内
    // （行很矮、视口很高）时继续追加，而不是等一次永远不会发生的相交状态翻转。
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setLimit((current) => Math.max(current, count) + batch);
        }
      },
      { root, rootMargin: PREFETCH_ROOT_MARGIN },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [batch, count, hasMore, sentinel]);

  return {
    visible: hasMore ? items.slice(0, count) : items,
    hasMore,
    sentinelRef: setSentinel,
  };
}
