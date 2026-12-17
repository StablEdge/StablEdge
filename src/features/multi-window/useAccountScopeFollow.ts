import { useEffect } from "react";
import { EVENT, type AccountScopeChangedEvent } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { currentWindowLabel } from "../../platform/windowIdentity";

/** 别的窗口换了账号作用域时本窗口需要重载；自己发起的切换由登录 / 登出流程就地处理。 */
export function shouldReloadForScopeChange(
  payload: AccountScopeChangedEvent,
  ownLabel: string,
): boolean {
  return payload.source_window !== ownLabel;
}

function reloadWindow(): void {
  window.location.reload();
}

/**
 * 多窗口共用一个宿主账号作用域：任一窗口登录 / 登出 / 切换账号后，其它窗口手里的
 * 前端状态与作用域令牌都属于旧账号（令牌已随版本号失效），只能整页重载重新启动。
 */
export function useAccountScopeFollow(reload: () => void = reloadWindow): void {
  useEffect(() => {
    const ownLabel = currentWindowLabel();
    const off = listenHostEvent(EVENT.HOST.ACCOUNT_SCOPE_CHANGED, (event) => {
      if (shouldReloadForScopeChange(event.payload, ownLabel)) reload();
    });
    return () => void off.then((unlisten) => unlisten());
  }, [reload]);
}
