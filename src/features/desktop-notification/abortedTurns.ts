/**
 * 最近一轮是被中止的对话。
 *
 * 用户亲手停下的一轮（停止按钮、撤回正在跑的一轮、切模式、删对话等，流以 aborted 收尾）不提醒。
 * 桌面系统通知在流收尾时当场就知道；手机推送只看「对话从在跑变成不在跑」，拿不到收尾帧，
 * 所以收尾时在这里记一笔，手机推送据此跳过。
 *
 * 每条流收尾都会改写这个对话的记录，所以读到的总是最近结束的那一轮；只存在内存里，不落盘。
 */
const abortedThreadIds = new Set<string>();

/** 一条流收尾时记一次；`aborted` 为真表示这一轮是被中止的。 */
export function noteTurnEnded(threadId: string, aborted: boolean): void {
  if (!threadId) return;
  if (aborted) abortedThreadIds.add(threadId);
  else abortedThreadIds.delete(threadId);
}

/** 这个对话最近结束的一轮是不是被中止的。 */
export function lastTurnAborted(threadId: string): boolean {
  return abortedThreadIds.has(threadId);
}

/** 换账号、登出时清空；测试也用。 */
export function resetAbortedTurns(): void {
  abortedThreadIds.clear();
}
