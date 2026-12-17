import { useEffect, useState } from "react";
import { logger } from "../../../platform/log";
import { subscribeWindowFocus } from "../../../platform/windowFocus";
import { dirStatsCache, type DirStats, type DirStatsCache } from "./dirStatsCache";

export interface DirStatsState {
  stats: DirStats | null;
  loading: boolean;
}

const IDLE: DirStatsState = { stats: null, loading: false };

/**
 * 项目根目录的文件数与体积。`refreshKey` 每变一次只表示「内容可能变了」：
 * 冷却期内的变化合并到冷却结束时统计一次，期间先显示上次的结果。
 * 定时器的到期时刻按上次统计完成时间算，刷新再频繁也不会把统计无限往后推。
 *
 * 窗口失焦时不发起统计（对话在后台跑工具时每写一个文件都会推进 refreshKey），
 * 重新聚焦后若已过冷却再补一次。
 */
export function useDirStats(
  rootPath: string | null,
  refreshKey: number,
  cache: DirStatsCache = dirStatsCache,
): DirStatsState {
  const [state, setState] = useState<DirStatsState>(IDLE);
  const windowFocused = useWindowFocused();

  useEffect(() => {
    if (!rootPath) {
      setState(IDLE);
      return;
    }
    let cancelled = false;
    const cached = cache.peek(rootPath) ?? null;
    setState({ stats: cached, loading: cached === null });
    if (!windowFocused) return;
    const timer = setTimeout(() => {
      cache
        .request(rootPath)
        .then((stats) => {
          if (!cancelled) setState({ stats, loading: false });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          logger.warn(`项目文件状态条统计失败 (${rootPath}): ${String(error)}`);
          setState({ stats: cache.peek(rootPath) ?? null, loading: false });
        });
    }, cache.msUntilStale(rootPath));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cache, rootPath, refreshKey, windowFocused]);

  return state;
}

/** 订阅失败时保持 true，退化为不看焦点。 */
function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(true);
  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void subscribeWindowFocus((next) => {
      if (!disposed) setFocused(next);
    }).then((dispose) => {
      if (disposed) dispose();
      else unsubscribe = dispose;
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);
  return focused;
}
