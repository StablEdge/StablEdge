/**
 * 接回宿主在途流后补一次完整水合（0.4.5，用户 11-17）。
 *
 * 界面崩溃后整页重载，`recoverHostActiveStreams` 只读一页历史、接上监听，对话没有水合；之后
 * 每次保存都被 fail-closed 门禁拦下（blocked partial save），新内容只留在内存里。插进来的
 * 跨对话消息并进正在跑的这一轮，也不会触发发送前的水合。这里在接管之后补水合：库里的完整
 * 历史与内存合并、补存没落盘的段，并放行之后的保存。
 *
 * 不阻塞接管：长对话读全量历史较慢，接管与界面加载不等它。水合失败时在该对话上挂
 * 「有未落盘内容」的错误条，不静默；下次发送前的水合会再试。
 *
 * 限并发、可见在前（Q-286 1c）：重启时可能有二十条流同时在跑，全量历史一起读进内存会把堆和 user.db
 * 同时压垮。正在看的对话先水合，其余每次最多 `RECOVERED_HYDRATE_CONCURRENCY` 条。
 */
import { logger } from "../../platform/log";
import type { ChatState } from "../chatState";
import { isThreadOnScreen } from "../streamHandlers/streamFlushWindow";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";
import type { ChatGet, ChatSet } from "./actionTypes";
import { clearUnsavedContentNoticePatch, unsavedContentNoticePatch } from "./unsavedContentNotice";

/** 接回在途流后同时做全量水合的对话数。 */
export const RECOVERED_HYDRATE_CONCURRENCY = 2;

/** 按「正在看的对话在前」排序，同一组内保持原顺序。 */
export function visibleThreadsFirst<T extends { thread_id: string }>(
  items: readonly T[],
  state: ChatState,
): T[] {
  const visible = items.filter((item) => isThreadOnScreen(state, item.thread_id));
  return [...visible, ...items.filter((item) => !visible.includes(item))];
}

export function hydrateRecoveredThreads(
  threadIds: readonly string[],
  set: ChatSet,
  get: ChatGet,
): Promise<void> {
  const generation = currentAccountScopeGeneration();
  const ordered = visibleThreadsFirst(
    [...new Set(threadIds)].map((threadId) => ({ thread_id: threadId })),
    get(),
  ).map((item) => item.thread_id);
  const hydrateOne = async (threadId: string) => {
    try {
      await get().ensureThreadHydrated(threadId);
      // 水合前被拦的保存可能已挂了提示；内存已并回并补存，撤掉。
      if (isCurrentAccountScopeGeneration(generation)) {
        set((state) => clearUnsavedContentNoticePatch(state, threadId));
      }
    } catch (error: unknown) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.warn(`[stream] 接回在途流后水合失败 thread=${threadId}:`, error);
      set((state) => unsavedContentNoticePatch(state, threadId));
    }
  };
  let next = 0;
  const worker = async () => {
    // 换号后排在后面的不再读：那是上一账号的对话。
    while (next < ordered.length && isCurrentAccountScopeGeneration(generation)) {
      const threadId = ordered[next];
      next += 1;
      await hydrateOne(threadId);
    }
  };
  const workers = Math.min(RECOVERED_HYDRATE_CONCURRENCY, ordered.length);
  return Promise.all(Array.from({ length: workers }, worker)).then(() => undefined);
}
