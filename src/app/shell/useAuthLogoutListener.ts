import { useEffect } from "react";
import { useAuthStore } from "../../stores/authStore";
import { EVENT } from "../../platform/events";
import { listenUiEvent } from "../../platform/listen";
import { logger } from "../../platform/log";

/**
 * 全局 `EVENT.UI.AUTH_LOGOUT` 订阅 hook（P7-7 PR-C 拆分自 `AppShell.tsx`）。
 *
 * 跨页面（含 chat / asset 弹窗）的 `apiClient` / 401 拦截器都通过 emit
 * `AUTH_LOGOUT` 触发 store 退出；本 hook 在 AppShell 注册唯一一份 listener，
 * 避免每个分支组件重复挂订阅。
 *
 * cancelled + unlistenFn 双保险：
 *   - listen reject 走 `logger.warn`，避免 unhandledrejection；
 *   - 注册成功后保存 `unlistenFn`，卸载时 best-effort 解绑；
 *   - 若注册期间 effect 已卸载（StrictMode dev 双挂载、HMR），立即调
 *     `fn()` 解绑刚拿到的句柄。
 */
export function useAuthLogoutListener(): void {
  useEffect(() => {
    let cancelled = false;
    let unlistenFn: (() => void) | null = null;
    listenUiEvent(EVENT.UI.AUTH_LOGOUT, () => {
      const store = useAuthStore.getState();
      if (store.isAuthenticated) {
        store.logout();
      }
    })
      .then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlistenFn = fn;
      })
      .catch((err) => {
        logger.warn("[auth] AUTH_LOGOUT listen registration failed", err);
      });
    return () => {
      cancelled = true;
      unlistenFn?.();
    };
  }, []);
}
