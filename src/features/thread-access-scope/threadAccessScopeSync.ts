/**
 * 对话访问范围镜像的事件订阅（docs/events.md §2.61）。
 *
 * 每个窗口都订阅 `thread_access_scope_changed` 更新自己的镜像；跳号时重拉全量。全局值变化不走这个
 * 事件，照旧由 `configStore` 反映。
 */
import { getThreadAccessScopeSnapshot } from "../../api/threadAccessScope";
import type { ThreadAccessScopeChangedPayload } from "../../generated/commands";
import { hasAccountScopeToken } from "../../platform/accountScope";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useThreadAccessScopeStore } from "../../stores/threadAccessScopeStore";

/**
 * 换号途中令牌已冻结，拉快照必然失败：直接跳过。新令牌装好后本订阅随外壳 key 重装，被
 * `resetUserStores` 清掉的镜像由 `ensureLoaded` 整份重拉。
 */
export async function resync(): Promise<void> {
  if (!hasAccountScopeToken()) {
    logger.debug("[thread-access-scope] resync skipped: account scope frozen");
    return;
  }
  try {
    useThreadAccessScopeStore.getState().replace(await getThreadAccessScopeSnapshot());
  } catch (error) {
    logger.warn("[thread-access-scope] resync failed", error);
  }
}

export function handleChanged(event: ThreadAccessScopeChangedPayload): void {
  if (!useThreadAccessScopeStore.getState().apply(event)) void resync();
}

/** 应用外壳里装一次（每个窗口各一份，随账号 `key` 重装），返回卸载函数。 */
export function installThreadAccessScopeSync(): () => void {
  const unlisten = listenHostEvent(EVENT.HOST.THREAD_ACCESS_SCOPE_CHANGED, (e) =>
    handleChanged(e.payload),
  );
  void useThreadAccessScopeStore.getState().ensureLoaded();
  return () => {
    void unlisten.then((fn) => fn());
  };
}
