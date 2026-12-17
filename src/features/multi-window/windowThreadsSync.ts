/**
 * 把本窗口打开的对话集合上报宿主（`window_threads_sync`，宿主整组替换登记）。
 *
 * 订阅 chatStore，集合（各栏标签 + 各栏当前对话，排序后比较）一变就去抖上报；对话列表
 * 载入前不报，免得新窗口把宿主为它预登记的启动对话报没了。宿主退回的 `rejected`
 * 是已被别的窗口打开的：本窗口摘掉它们的标签（不丢弃空对话），其中若有当前对话就切到它的所在窗口。
 */
import type { WindowThreadOwner } from "../../generated/commands";
import { logger } from "../../platform/log";
import { syncWindowThreads } from "../../platform/windowIdentity";
import { useChatStore } from "../../stores/chatStore";
import type { ChatState } from "../../stores/chatState";
import { closeThreadTabsHere, openThreadIdsHere } from "./closeThreadTabs";
import { WINDOW_THREADS_SYNC_DEBOUNCE_MS } from "./constants";
import { focusThreadOwnerWindow, useThreadOwnersStore } from "./threadOwnersStore";

/** 处理宿主退回的对话：记进缓存、摘本窗口标签；当前对话被退回时切到它的所在窗口。 */
export function handleRejectedThreads(rejected: readonly WindowThreadOwner[]): void {
  if (rejected.length === 0) return;
  const activeId = useChatStore.getState().activeThreadId;
  // 先记缓存再摘标签：摘标签改选相邻对话时，switchThread 已能认出这些是别的窗口的。
  useThreadOwnersStore.getState().merge(rejected);
  for (const owner of rejected) closeThreadTabsHere(owner.thread_id);
  if (activeId && rejected.some((owner) => owner.thread_id === activeId)) {
    void focusThreadOwnerWindow(activeId);
  }
}

/** 开始跟随 chatStore 上报；返回停止函数。 */
export function startWindowThreadsSync(): () => void {
  let lastKey: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const push = async () => {
    const ids = openThreadIdsHere(useChatStore.getState());
    try {
      const result = await syncWindowThreads(ids);
      handleRejectedThreads(result.rejected);
    } catch (error) {
      // 下次集合变化时整组重报；不在这里重试，免得宿主不可用时刷日志。
      lastKey = null;
      logger.warn(`上报本窗口打开的对话失败: ${String(error)}`);
    }
  };

  const check = (state: ChatState) => {
    if (!state._loaded) return;
    const key = openThreadIdsHere(state).join("\n");
    if (key === lastKey) return;
    lastKey = key;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void push();
    }, WINDOW_THREADS_SYNC_DEBOUNCE_MS);
  };

  const unsubscribe = useChatStore.subscribe(check);
  check(useChatStore.getState());
  return () => {
    unsubscribe();
    if (timer) clearTimeout(timer);
  };
}
