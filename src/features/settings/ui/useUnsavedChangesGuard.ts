import { useEffect } from "react";

/**
 * 有未保存修改时，关窗 / 刷新前让系统弹「确定离开」（X2）。
 * 只在 dirty 期间挂监听，保存或撤销后立即解除。
 */
export function useUnsavedChangesGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // 旧版 Chromium 只认 returnValue。
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
}
