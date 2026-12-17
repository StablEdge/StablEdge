/**
 * 「全部标为已读」（0.4.7）：项目右键覆盖这个抽屉的对话，侧栏空白处右键覆盖侧栏里看得到的全部对话。
 *
 * 已读 / 未读只在前端（chatStore 的完成未读蓝点与意外中断红点），宿主里没有这份状态，
 * 所以这里和「打开对话即清」走同一个 `markThreadsSeen`，不调命令。
 */
import { useCallback } from "react";
import { useChatStore } from "../../../stores/chatStore";
import { markThreadsSeen } from "../../../stores/chatActions/threadAttention";

interface IdLike {
  id: string;
}

/** 列表里有没有蓝点或红点。 */
export function hasAttentionAmong(
  state: { completedUnreadThreadIds?: string[]; interruptedThreadIds?: string[] },
  threads: readonly IdLike[],
): boolean {
  const unread = state.completedUnreadThreadIds ?? [];
  const interrupted = state.interruptedThreadIds ?? [];
  if (unread.length === 0 && interrupted.length === 0) return false;
  const flagged = new Set([...unread, ...interrupted]);
  return threads.some((thread) => flagged.has(thread.id));
}

/** 把这些对话的蓝点、红点都清掉。 */
export function markThreadsRead(threads: readonly IdLike[]): void {
  if (threads.length === 0) return;
  useChatStore.setState((state) => markThreadsSeen(state, ...threads.map((thread) => thread.id)));
}

/** 有未读时返回「全部标为已读」的回调，没有时返回 undefined（菜单就不显示这一项）。 */
export function useMarkAllRead(threads: readonly IdLike[]): (() => void) | undefined {
  const hasAttention = useChatStore((state) => hasAttentionAmong(state, threads));
  const markAll = useCallback(() => markThreadsRead(threads), [threads]);
  return hasAttention ? markAll : undefined;
}
