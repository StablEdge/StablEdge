/**
 * 未水合对话的保存被 fail-closed 门禁拦下（blocked partial save）时的上报。
 *
 * 被拦的内容还在内存里，要等下一次完整水合合并回库；在那之前每次保存都会被拦，流式期间
 * 每个节流窗口一次。所以日志每个对话只记一次（放行一次保存后重新计），订阅方每次都会收到
 * 通知，自己决定是否提示「有未落盘内容」。不依赖 Zustand，避免 persistence → store 的循环依赖。
 */
import { currentAccountScopeGeneration } from "../platform/accountScope";
import { logger } from "../platform/log";

type SaveBlockedListener = (threadId: string) => void;

const listeners = new Set<SaveBlockedListener>();
const loggedThreads = new Set<string>();

function key(threadId: string): string {
  return `${currentAccountScopeGeneration()}:${threadId}`;
}

export function onThreadSaveBlocked(listener: SaveBlockedListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function reportBlockedPartialSave(threadId: string): void {
  const scopedKey = key(threadId);
  if (!loggedThreads.has(scopedKey)) {
    loggedThreads.add(scopedKey);
    logger.error(`[chat-persistence] blocked partial save thread=${threadId}`);
  }
  for (const listener of listeners) listener(threadId);
}

/** 该对话的保存已放行：之后再被拦时重新记一次日志。 */
export function clearBlockedSaveLog(threadId: string): void {
  loggedThreads.delete(key(threadId));
}

export function resetBlockedSaveLog(): void {
  loggedThreads.clear();
}
