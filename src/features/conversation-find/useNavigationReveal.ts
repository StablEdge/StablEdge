/**
 * 消息列表侧的一次性跳转（通知 / 全局搜索 / 问题卡，没有 ordinal）生命周期：
 * - 只有待定位的请求才让渲染窗口移向锚点、暂停裁剪；已消费的请求只剩投影里的锚点附近。
 * - 兜底清除：出现新的用户轮、点「回到底部」时删掉该对话的非查找类请求（发送消息时
 *   由 `dismissTurnNotices` 清）。Ctrl+F（有 ordinal）的请求不受影响。
 */
import { useCallback, useEffect, useRef } from "react";
import { useConversationFindStore } from "./conversationFindStore";
import { pendingReveal } from "./pendingReveal";

/** 仍待定位的请求的目标段；已消费或没有请求时为 undefined。 */
export function usePendingRevealSegmentId(threadId: string | null): string | undefined {
  return useConversationFindStore((s) =>
    threadId ? pendingReveal(s.revealByThread[threadId])?.segmentId : undefined,
  );
}

/**
 * 新用户轮出现时清掉已消费的一次性请求，并返回「回到底部」时调用的清除函数。
 * 首次拿到最新轮（对话刚加载、后台标签切回）不算新轮；待定位的请求也不在这里清，
 * 免得切入时冻结的旧轮次刷新成新轮次，把还没落地的跳转提前丢掉。
 */
export function useNavigationRevealRelease(
  threadId: string | null,
  latestRoundId: string | null,
  sentByUser: boolean,
): () => void {
  const previousRef = useRef(latestRoundId);
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = latestRoundId;
    // 系统轮只更新参照 id，下一次本人发送仍能释放之前的定位。
    if (!threadId || !sentByUser || previous === null || previous === latestRoundId) return;
    const store = useConversationFindStore.getState();
    if (store.revealByThread[threadId]?.consumed) store.clearNavigationReveal(threadId);
  }, [latestRoundId, sentByUser, threadId]);

  return useCallback(() => {
    if (threadId) useConversationFindStore.getState().clearNavigationReveal(threadId);
  }, [threadId]);
}
