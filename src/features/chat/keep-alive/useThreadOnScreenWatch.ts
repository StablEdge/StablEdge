import { useEffect } from "react";
import { watchThreadOnScreen } from "../../../stores/streamHandlers/streamFlushWindow";

/**
 * 不在对话分栏里、却在屏幕上实时显示某条线程的面板（编辑区的子代理实况标签、团队成员的过程面板）
 * 挂载时登记，卸载时注销。登记期间这条线程的流帧按「看得见」处理：照常合帧、立刻通知，不进后台
 * 暂缓（Q-286 1c）。按引用计数，同一线程多处在看时一处卸载不影响其余。
 */
export function useThreadOnScreenWatch(threadId: string | null, enabled = true): void {
  useEffect(() => {
    if (!threadId || !enabled) return;
    return watchThreadOnScreen(threadId);
  }, [threadId, enabled]);
}
