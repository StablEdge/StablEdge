/**
 * 启动时选服务器，以及都不通时在后台重探。
 *
 * 以前整轮探活都不通就整页停在「无法连接到任何服务器」：服务器暂时挂了、网络慢一拍、代理还没起来，
 * 用户都进不了登录页（0.4.6-3，用户 12-07 定改）。现在只探一轮：探通就用探通的那台；不通就先用
 * 上次连上的那台（没有就用注册表第一条）放行，登录页和主界面照常出来，后台接着探，探通再换上去。
 * 只有注册表为空（构建没配服务器）时还显示错误页。真正要拦人的只有服务端明确答复「低于最低版本、
 * 必须更新」，那归更新检查（`features/updates`）管，不在这里。
 */
import { fallbackServer, routeServerOnce, type ActiveServer } from "../../api/auth";
import { logger } from "../../platform/log";

/** 后台重探的间隔：先快后慢，最后一档一直用到探通。每轮失败都会记探活日志，所以最后一档不要太密。 */
export const SERVER_RECHECK_DELAYS_MS = [3_000, 10_000, 30_000, 60_000] as const;

export type StartupRoute = {
  /** null = 注册表为空，只有这种情况显示错误页。 */
  server: ActiveServer | null;
  /** false = 这一轮都没探通，`server` 是兜底的那台。 */
  reachable: boolean;
};

export async function routeForStartup(): Promise<StartupRoute> {
  const routed = await routeServerOnce().catch((error: unknown) => {
    logger.warn("[startup] server probe threw", error);
    return null;
  });
  if (routed) return { server: routed, reachable: true };
  return { server: fallbackServer(), reachable: false };
}

/** 按 `SERVER_RECHECK_DELAYS_MS` 一轮轮探，探通一次就回调并停下。返回取消函数。 */
export function recheckUntilReachable(onReachable: (server: ActiveServer) => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (attempt: number) => {
    const delay = SERVER_RECHECK_DELAYS_MS[Math.min(attempt, SERVER_RECHECK_DELAYS_MS.length - 1)];
    timer = setTimeout(() => {
      void routeServerOnce()
        .catch(() => null)
        .then((server) => {
          if (stopped) return;
          if (server) onReachable(server);
          else schedule(attempt + 1);
        });
    }, delay);
  };
  schedule(0);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
