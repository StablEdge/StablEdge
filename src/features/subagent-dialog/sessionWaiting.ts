/**
 * 本次运行里真的还在等主 Agent 回答的子代理（方案 5e：重启后待回答的 ask_main 标「已中断」）。
 *
 * 卡片上的 `phase=waiting` 随对话落库；应用重启后 sidecar 里的提问已不在，卡片却还记着 waiting。
 * 这里只在内存里记本次运行收到过 waiting、还没收到下文的 worker：卡片是 waiting 但不在这里时按已中断显示。
 */
const waiting = new Set<string>();

/** worker_state / worker_done 到达时更新；`isWaiting` 为 phase 是否为 waiting。 */
export function noteWorkerWaiting(workerId: string, isWaiting: boolean): void {
  if (!workerId) return;
  if (isWaiting) waiting.add(workerId);
  else waiting.delete(workerId);
}

export function isWaitingThisSession(workerId: string): boolean {
  return waiting.has(workerId);
}

export function resetSessionWaitingForTests(): void {
  waiting.clear();
}
