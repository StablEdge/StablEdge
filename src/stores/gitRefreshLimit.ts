/**
 * 限并发地刷新一组仓库根：同时最多 `limit` 个在途，按给定顺序依次开始。
 *
 * 单个根的失败由 `refresh` 自己记日志（gitStore 的 loadRoot 不抛错）；若仍抛出，与原先的
 * `Promise.all` 一样整体拒绝，但已开始的其余刷新照常跑完。
 */
import { GIT_REFRESH_MAX_PARALLEL } from "./gitRefreshConstants";

export async function refreshEach(
  roots: readonly string[],
  refresh: (root: string) => Promise<void>,
  limit: number = GIT_REFRESH_MAX_PARALLEL,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < roots.length) {
      const root = roots[next];
      next += 1;
      await refresh(root);
    }
  };
  const workers = Math.max(1, Math.min(limit, roots.length));
  await Promise.all(Array.from({ length: workers }, worker));
}
