import { useEffect, useRef } from "react";

/**
 * 顶部哨兵进入"视口上方 1.5 个视口"范围时请求更早一页。
 * 哨兵位于所有已加载轮次之上，因此只有当已加载但未挂载的轮次快被滚完时才会触发。
 */
export const HISTORY_PREFETCH_ROOT_MARGIN = "150% 0px 0px 0px";
/** 底部哨兵：进入"视口下方 1.5 个视口"范围时放回窗口下方被裁掉的轮次。 */
export const LATER_PREFETCH_ROOT_MARGIN = "0px 0px 150% 0px";

export function useHistoryAutoLoader(
  hasMore: boolean,
  onLoadMore: () => void,
  scrollContainerRef: React.RefObject<HTMLDivElement | null>,
  contentVersion: number,
  rootMargin = HISTORY_PREFETCH_ROOT_MARGIN,
) {
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollContainerRef.current;
    if (!hasMore || !sentinel || !root) return;
    let requested = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (requested || !entries.some((entry) => entry.isIntersecting)) return;
        requested = true;
        onLoadMore();
      },
      { root, rootMargin },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [contentVersion, hasMore, onLoadMore, rootMargin, scrollContainerRef]);

  return sentinelRef;
}
