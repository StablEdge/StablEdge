/**
 * 标签页 / 侧栏的「看过即消」提示：完成后未读（蓝点）与意外中断（红点）。
 * 两者同一套清除时机——用户打开这条对话即清；意外中断另在该对话重新开始一轮流时清。
 */
import type { ChatState } from "../chatState";

type AttentionLists = Pick<ChatState, "completedUnreadThreadIds" | "interruptedThreadIds">;

/** 用户打开了这些对话：从未读与中断列表里移除。 */
export function markThreadsSeen(state: AttentionLists, ...ids: (string | null)[]): AttentionLists {
  const seen = new Set(ids.filter((id): id is string => Boolean(id)));
  const keep = (threadId: string) => !seen.has(threadId);
  return {
    completedUnreadThreadIds: state.completedUnreadThreadIds.filter(keep),
    interruptedThreadIds: (state.interruptedThreadIds ?? []).filter(keep),
  };
}

/** 流结束时把对话记进列表：用户正看着它（或已在列表里）就不动。 */
export function withThreadNotice(list: string[], threadId: string, visible: boolean): string[] {
  return visible || list.includes(threadId) ? list : [...list, threadId];
}

/**
 * 某对话重新开始一轮流（发送、续跑、恢复宿主活动流）时，它的中断红点作废。
 * 返回需要写回的 patch；没有变化时返回 null。
 */
export function interruptedPatchOnStreamStart(
  state: Pick<ChatState, "streamingByThread" | "interruptedThreadIds">,
  previous: Pick<ChatState, "streamingByThread">,
): Pick<ChatState, "interruptedThreadIds"> | null {
  const list = state.interruptedThreadIds ?? [];
  if (list.length === 0 || state.streamingByThread === previous.streamingByThread) return null;
  const next = list.filter(
    (threadId) => !state.streamingByThread[threadId] || previous.streamingByThread[threadId],
  );
  return next.length === list.length ? null : { interruptedThreadIds: next };
}
