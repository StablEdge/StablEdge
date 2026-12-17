/**
 * 按账号作用域常驻的数据（待办、定时工作流、对话定时收件箱……）什么时候该（重）读。
 *
 * - 有账号登录的形态：已登录、不在退出途中、作用域令牌已装好。退出时宿主先切回设备作用域并递增
 *   scopeRevision，此时 isAuthenticated 还没落成 false，只能靠 logoutPending 挡住。
 * - 没有账号登录的形态（StablEdge Me）：不走登录，isAuthenticated 恒为 false，只看令牌；
 *   启动时外壳可能还在取令牌，登录态又不会再变，所以先等令牌装好再读（P-027：否则一次都不读）。
 */
import { useEffect } from "react";
import { hasAccountScopeToken, whenAccountScopeReady } from "../platform/accountScope";
import { BUILD_CAPS } from "../platform/buildFlavor";
import { logger } from "../platform/log";
import { useAuthStore } from "./authStore";

export function accountScopeReadyForRefresh(): boolean {
  const auth = useAuthStore.getState();
  const signedIn = !BUILD_CAPS.ACCOUNT_LOGIN || (auth.isAuthenticated && !auth.logoutPending);
  return signedIn && hasAccountScopeToken();
}

/** 登录 / 换号 / 退出完成后读一次；`refresh` 要是稳定引用（模块级函数）。 */
export function useRefreshOnAccountScope(refresh: () => void, logTag: string): void {
  const scopeRevision = useAuthStore((state) => state.scopeRevision);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const logoutPending = useAuthStore((state) => state.logoutPending);

  useEffect(() => {
    if (BUILD_CAPS.ACCOUNT_LOGIN) {
      if (accountScopeReadyForRefresh()) refresh();
      return;
    }
    let live = true;
    void whenAccountScopeReady()
      .catch((error: unknown) => logger.warn(`[${logTag}] account scope not ready`, error))
      .then(() => {
        if (live && accountScopeReadyForRefresh()) refresh();
      });
    return () => {
      live = false;
    };
  }, [scopeRevision, isAuthenticated, logoutPending, refresh, logTag]);
}
