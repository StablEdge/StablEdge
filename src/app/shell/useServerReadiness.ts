import { useCallback, useEffect, useState } from "react";
import { apiClient } from "../../api/client";
import { useAuthStore } from "../../stores/authStore";
import { CREDENTIALS_IDLE } from "../../stores/authStoreSupport";
import { logger } from "../../platform/log";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import type { StartupFailure } from "../../api/diagnostics";
import { recheckUntilReachable, routeForStartup } from "./serverRoute";

/**
 * apiClient 初始化与 server readiness hook（P7-7 PR-C 拆分自 `AppShell.tsx`）。
 *
 * 行为：
 * - 仅当 `startupFailure === null`（宿主报告 healthy）才执行 `apiClient.initialize`；
 * - 服务器怎么选见 `serverRoute.ts`：探不通也放行，用兜底的那台恢复会话，并在后台重探；
 * - 恢复会话结束才置 `serverReady`（期间保持加载态，不闪登录页）；
 * - 只有注册表为空（或初始化本身抛错）才 `serverError = true`，由 UI 展示重试按钮；
 * - 后台探通后换上探通的那台；这时还停在登录页、又没有进行到一半的登录，就再恢复一次会话，
 *   之前因为连不上退回登录页的用户不用重新输密码。
 *
 * `retry` 把内部状态归零让 effect 重跑一次（重置 serverError + serverReady）。
 *
 * 重试入参：cancelled 闭包 + try/catch 串起来，避免 unhandledrejection 与
 * StrictMode dev 双挂载下对已卸载树的 setState。
 *
 * 没有账号登录能力的形态（StablEdge Me）没有服务器可探：直接就绪，不初始化 apiClient、不恢复会话。
 */
export function useServerReadiness(startupFailure: StartupFailure | null | undefined) {
  const [serverReady, setServerReady] = useState(
    () => !BUILD_CAPS.ACCOUNT_LOGIN || apiClient.isReady,
  );
  const [serverError, setServerError] = useState(false);
  const [rechecking, setRechecking] = useState(false);

  useEffect(() => {
    if (startupFailure !== null) return;
    if (serverReady) return;
    let cancelled = false;
    let reachable = true;
    const route = async () => {
      const startup = await routeForStartup();
      reachable = startup.reachable;
      return startup.server;
    };
    apiClient
      .initialize(route)
      .then(async (server) => {
        if (cancelled) return;
        if (!server) {
          setServerReady(true);
          setServerError(true);
          return;
        }
        if (!reachable) {
          logger.warn("[startup] no server reachable; continuing with fallback, rechecking");
          setRechecking(true);
        }
        // 会话恢复完再放行：否则 `isAuthenticated` 仍是 false 的这几百毫秒会先渲染登录页。
        await useAuthStore
          .getState()
          .tryRestoreSession()
          .catch((err: unknown) => logger.warn("[startup] tryRestoreSession failed", err));
        if (!cancelled) setServerReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        logger.warn("[startup] apiClient.initialize failed", err);
        setServerReady(true);
        setServerError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [serverReady, startupFailure]);

  useEffect(() => {
    if (!rechecking) return;
    return recheckUntilReachable((server) => {
      setRechecking(false);
      void apiClient
        .initialize(async () => server)
        .then(restoreAfterReconnect)
        .catch((err: unknown) =>
          logger.warn("[startup] switching to reachable server failed", err),
        );
    });
  }, [rechecking]);

  const retry = useCallback(() => {
    if (!BUILD_CAPS.ACCOUNT_LOGIN) return;
    setServerError(false);
    setServerReady(false);
  }, []);

  return { serverReady, serverError, retry };
}

async function restoreAfterReconnect(): Promise<void> {
  const auth = useAuthStore.getState();
  const idle =
    !auth.isAuthenticated &&
    !auth.loading &&
    !auth.logoutPending &&
    auth.passwordChangeMode === null &&
    // 还在填账号密码那一步：选企业、建企业会话时不插手。
    auth.loginStage === CREDENTIALS_IDLE.loginStage;
  if (!idle) return;
  await auth.tryRestoreSession();
}
