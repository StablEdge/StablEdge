import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { DIR_STATS_MIN_INTERVAL_MS } from "./constants";

export interface DirStats {
  fileCount: number;
  totalBytes: number;
  /** 宿主遍历超出预算提前停止：两个数字都是下限。 */
  truncated: boolean;
}

interface Entry {
  stats?: DirStats;
  /** 上次统计完成（成功或失败）的时刻；失败也计入，避免出错的路径被反复重扫。 */
  settledAt?: number;
  inflight?: Promise<DirStats>;
}

export type DirStatsFetcher = (path: string) => Promise<DirStats>;

const defaultFetcher: DirStatsFetcher = async (path) => {
  const info = await invokeCmd(CMD.STORAGE_DIRECTORY_SIZE, { path });
  return {
    fileCount: info.file_count,
    totalBytes: info.total_bytes,
    truncated: info.truncated,
  };
};

/**
 * 按路径缓存目录统计：同一路径同时只跑一次（后来者共用在途结果），完成后
 * {@link DIR_STATS_MIN_INTERVAL_MS} 内再请求直接给缓存。宿主的遍历一旦开始就停不下来，
 * 前端丢弃过期结果并不会减少宿主的工作量，必须在发起之前拦住。
 */
export function createDirStatsCache(
  fetcher: DirStatsFetcher = defaultFetcher,
  minIntervalMs = DIR_STATS_MIN_INTERVAL_MS,
) {
  const entries = new Map<string, Entry>();

  const entryOf = (path: string): Entry => {
    const existing = entries.get(path);
    if (existing) return existing;
    const created: Entry = {};
    entries.set(path, created);
    return created;
  };

  const msUntilStale = (path: string, now = Date.now()): number => {
    const settledAt = entries.get(path)?.settledAt;
    if (settledAt === undefined) return 0;
    return Math.max(0, settledAt + minIntervalMs - now);
  };

  return {
    /** 已有的统计结果（可能已过期），用于先显示旧值。 */
    peek(path: string): DirStats | undefined {
      return entries.get(path)?.stats;
    },

    /** 距离允许下一次统计还要等多久；0 表示现在就可以发起。 */
    msUntilStale,

    /** 在途就复用；冷却期内给缓存；否则发起一次新统计。 */
    request(path: string, now = Date.now()): Promise<DirStats> {
      const entry = entryOf(path);
      if (entry.inflight) return entry.inflight;
      if (entry.stats && msUntilStale(path, now) > 0) return Promise.resolve(entry.stats);
      const inflight = fetcher(path).then(
        (stats) => {
          entry.stats = stats;
          entry.settledAt = Date.now();
          entry.inflight = undefined;
          return stats;
        },
        (error: unknown) => {
          entry.settledAt = Date.now();
          entry.inflight = undefined;
          throw error;
        },
      );
      entry.inflight = inflight;
      return inflight;
    },
  };
}

export type DirStatsCache = ReturnType<typeof createDirStatsCache>;

/** 同一窗口内共享：面板重挂、切回同一项目都不重扫。 */
export const dirStatsCache = createDirStatsCache();
