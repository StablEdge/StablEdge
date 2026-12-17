/**
 * 指示条「已完成」提示的自动收起：`endedReason === "done"` 持续
 * {@link ACTING_DONE_AUTO_DISMISS_MS} 后调用 `dismiss(tabId)`。
 *
 * error / stopped 不自动收起（需要用户看到并手动关闭）。期间状态变化（重新 active、
 * 被手动关闭而移除）或组件卸载都会触发 effect 清理，清掉定时器，不会误关新状态。
 */
import { useEffect } from "react";
import type { BrowserAgentEndReason } from "../../stores/browserAgentActingStore";

/** 「已完成」提示自动收起前的停留时长（毫秒）。 */
export const ACTING_DONE_AUTO_DISMISS_MS = 4000;

export function useActingDoneAutoDismiss(
  tabId: string,
  active: boolean | undefined,
  endedReason: BrowserAgentEndReason | null | undefined,
  dismiss: (tabId: string) => void,
): void {
  const shouldAutoDismiss = active === false && endedReason === "done";
  useEffect(() => {
    if (!shouldAutoDismiss) return;
    const timer = setTimeout(() => dismiss(tabId), ACTING_DONE_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [shouldAutoDismiss, tabId, dismiss]);
}
