/**
 * 对话最近一次摆在屏幕上的时间（会话期，不持久化）。挂在 chatStore 的订阅上：可见集合
 * （每栏的活动对话）一变，进入和离开的对话都记下当前时间，所有改活动标签的路径都能接住。
 * 本次运行里从没出现过的对话没有记录，按「很久没看」处理。
 */
import type { ChatState } from "../../../stores/chatState";
import { visibleChatThreadIds } from "../../../stores/chatActions/chatGroupActions";

const lastVisibleAt = new Map<string, number>();

/** chatStore 订阅回调：可见集合有进有出时打时间戳。 */
export function recordVisibleChange(
  state: ChatState,
  previous: ChatState,
  now: number = Date.now(),
): void {
  if (
    state.activeThreadId === previous.activeThreadId &&
    state.chatGroups === previous.chatGroups &&
    state.focusedChatGroupId === previous.focusedChatGroupId
  ) {
    return;
  }
  const current = new Set(visibleChatThreadIds(state));
  const before = new Set(visibleChatThreadIds(previous));
  for (const id of current) if (!before.has(id)) lastVisibleAt.set(id, now);
  for (const id of before) if (!current.has(id)) lastVisibleAt.set(id, now);
}

export function lastVisibleAtOf(threadId: string): number | undefined {
  return lastVisibleAt.get(threadId);
}

/** 仅测试用。 */
export function resetTabViewClockForTest(): void {
  lastVisibleAt.clear();
}
