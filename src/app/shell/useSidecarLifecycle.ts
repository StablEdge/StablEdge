import { useCallback, useEffect, useState } from "react";
import {
  EVENT,
  type HostEventName,
  type HostEventPayloadMap,
  type SidecarLifecycleSnapshot,
} from "../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { CMD } from "../../platform/commands";
import { invokeCommand, CommandError } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type { StartupFailure } from "../../api/diagnostics";

/**
 * sidecar lifecycle 编排 hook（P7-7 PR-C 拆分自 `AppShell.tsx`）。
 *
 * 责任：
 *
 *   1. **冷启动时序陷阱**：Tauri 的 `emit` 是瞬时事件，宿主可能在前端完成
 *      `listen` 注册之前就发出 `sidecar_ready`，单纯监听永远收不到。修正
 *      做法：listen 注册完毕后**立即** invoke `sidecar_lifecycle_state`
 *      补读一次当前快照，事件流 + 快照两路信息合并成同一个可观测源。
 *   2. **纵深防御**：宿主侧在 Tauri `setup` 内同步 `manage(AppState)`，正常
 *      路径前端任何 `invoke` 都拿得到 state；但 Tauri 版本升级、插件改动、
 *      甚至 `listen()` 本身注册失败（权限策略 / 运行时异常）都可能打破这一
 *      前提。本 hook 同时做三件事：
 *        - `safeListenHost()`：listen 注册失败转 warning 并返回 null，不阻塞补读；
 *        - `snapshotWithRetry()`：补读失败时 100/200/400ms 三次指数退避；
 *        - 用 IIFE + cancelled 闭包串起来，整条链路始终被 try/await 覆盖，
 *          避免任一步产生 unhandledrejection。
 *   3. **未知态超时治理**：`SIDECAR_UNKNOWN_TIMEOUT_MS` 内仍是 `unknown` 时
 *      触发 `SIDECAR_RESTART_IF_UNKNOWN` 命令。
 *   4. 暴露 `retrySidecar` 给失败页"重试 Sidecar"按钮。
 *
 *   作用域说明：
 *     - `serverReady` 约束后端 API 服务器的连通性（现有登录页前置条件）。
 *     - `sidecar_*` 约束宿主内 Python sidecar 的 healthy + scope 推送 2xx。
 *   P3-1 起，本地 sidecar lifecycle 进入 UI 状态：后端 API 不可达与
 *   sidecar 不可用分别展示，避免把两类故障合并成单一 serverError。
 */
const SIDECAR_UNKNOWN_TIMEOUT_MS = 30_000;
const SIDECAR_UNKNOWN_POLL_MS = 1_000;

export function useSidecarLifecycle(startupFailure: StartupFailure | null | undefined) {
  const [sidecarLifecycle, setSidecarLifecycle] = useState<SidecarLifecycleSnapshot>({
    status: "unknown",
  });
  const [sidecarRestarting, setSidecarRestarting] = useState(false);

  useEffect(() => {
    // **P5 评审深修**：startup failure 命中后宿主 setup 已经返回 Ok 但
    // AppState 未注册，`sidecar_lifecycle_state` 等命令必然 reject。这里
    // 直接短路，避免在失败页上把"sidecar lifecycle snapshot query failed"
    // 反复刷进 logger 噪音。
    if (startupFailure !== null) return;
    let cancelled = false;
    const unsubscribers: Array<() => void> = [];
    let unknownPollTimer: ReturnType<typeof setTimeout> | null = null;
    const unknownStartedAt = Date.now();

    const clearUnknownPoll = () => {
      if (unknownPollTimer) {
        clearTimeout(unknownPollTimer);
        unknownPollTimer = null;
      }
    };

    const handleSnapshot = (snap: SidecarLifecycleSnapshot) => {
      if (cancelled) return;
      switch (snap.status) {
        case "ready":
          clearUnknownPoll();
          setSidecarLifecycle(snap);
          logger.info("[sidecar] ready (snapshot)", snap);
          break;
        case "failed":
          clearUnknownPoll();
          setSidecarLifecycle(snap);
          logger.warn("[sidecar] failed (snapshot)", snap);
          break;
        case "restarting":
          clearUnknownPoll();
          setSidecarLifecycle(snap);
          break;
        case "unknown":
          setSidecarLifecycle(snap);
          break;
      }
    };

    const snapshotWithRetry = async (): Promise<SidecarLifecycleSnapshot | null> => {
      const delays = [100, 200, 400];
      let lastErr: unknown;
      for (let attempt = 0; attempt <= delays.length; attempt += 1) {
        if (cancelled) return null;
        try {
          return await invokeCommand<SidecarLifecycleSnapshot>(CMD.SIDECAR_LIFECYCLE_STATE);
        } catch (err) {
          lastErr = err;
          if (attempt < delays.length) {
            await new Promise((r) => setTimeout(r, delays[attempt]));
          }
        }
      }
      if (!cancelled) {
        if (CommandError.is(lastErr)) {
          logger.warn(
            "[sidecar] lifecycle snapshot query failed after retries",
            lastErr.code,
            lastErr.message,
          );
        } else {
          logger.warn("[sidecar] lifecycle snapshot query failed after retries", lastErr);
        }
      }
      return null;
    };

    const markUnknownTimedOut = () => {
      setSidecarRestarting(true);
      invokeCommand<SidecarLifecycleSnapshot>(CMD.SIDECAR_RESTART_IF_UNKNOWN)
        .then((snap) => {
          if (!cancelled) setSidecarLifecycle(snap);
        })
        .catch((err) => {
          if (cancelled) return;
          const message = CommandError.is(err) ? err.message : String(err);
          setSidecarLifecycle({
            status: "failed",
            code: CommandError.is(err) ? err.code : "SIDECAR_RESTART_FAILED",
            message,
            retryable: true,
          });
          logger.warn("[sidecar] lifecycle timeout restart failed", err);
        })
        .finally(() => {
          if (!cancelled) setSidecarRestarting(false);
        });
    };

    const scheduleUnknownPoll = () => {
      if (cancelled || unknownPollTimer) return;
      const elapsed = Date.now() - unknownStartedAt;
      if (elapsed >= SIDECAR_UNKNOWN_TIMEOUT_MS) {
        markUnknownTimedOut();
        return;
      }

      const delay = Math.min(SIDECAR_UNKNOWN_POLL_MS, SIDECAR_UNKNOWN_TIMEOUT_MS - elapsed);
      unknownPollTimer = setTimeout(async () => {
        unknownPollTimer = null;
        const snap = await snapshotWithRetry();
        if (!snap || cancelled) return;
        handleSnapshot(snap);
        if (snap.status === "unknown") {
          scheduleUnknownPoll();
        }
      }, delay);
    };

    // listen 注册也要兜底：某些 Tauri 运行期异常会让 listen() reject（历史上
    // 插件权限不全、WebView 生命周期竞态都出现过），如果这里没接住会变成
    // unhandledrejection，同时让补读链路被短路。
    //
    // `safeListenHost` 是 `listenHostEvent` 的 try/catch 薄包，保留原契约
    // （事件名从 `EVENT.HOST.*` 推导、payload 强类型）同时把 reject 降级为
    // `null`，让调用方可以继续走 `snapshotWithRetry` 补读路径。
    const safeListenHost = async <N extends HostEventName>(
      name: N,
      handler: (evt: { payload: HostEventPayloadMap[N] }) => void,
    ): Promise<UnlistenFn | null> => {
      try {
        return await listenHostEvent(name, handler);
      } catch (err) {
        logger.warn("[sidecar] listen registration failed", name, err);
        return null;
      }
    };

    (async () => {
      // cancelled 守卫：unlisten 与事件队尾投递存在竞态（HMR / StrictMode / 窗口关闭
      // 后），handler 内若不先看 `cancelled` 仍会触达卸载后 setState。
      const readyUnsub = await safeListenHost(EVENT.HOST.SIDECAR_READY, (evt) => {
        if (cancelled) return;
        clearUnknownPoll();
        setSidecarLifecycle({ status: "ready", generation: evt.payload.generation });
        logger.info("[sidecar] ready (event)", evt.payload);
      });
      const failedUnsub = await safeListenHost(EVENT.HOST.SIDECAR_FAILED, (evt) => {
        if (cancelled) return;
        clearUnknownPoll();
        setSidecarLifecycle({
          status: "failed",
          code: evt.payload.code,
          message: evt.payload.message,
          retryable: evt.payload.retryable,
        });
        logger.warn("[sidecar] failed (event)", evt.payload);
      });
      // 崩溃后宿主自动重启：主界面不卸载，只显示「重启中」提示，成功后由 ready 事件复位。
      const restartingUnsub = await safeListenHost(EVENT.HOST.SIDECAR_RESTARTING, (evt) => {
        if (cancelled) return;
        clearUnknownPoll();
        setSidecarLifecycle({ status: "restarting", attempt: evt.payload.attempt });
        logger.warn("[sidecar] restarting after crash (event)", evt.payload);
      });

      const subscribed = [readyUnsub, failedUnsub, restartingUnsub];
      if (cancelled) {
        for (const fn of subscribed) fn?.();
        return;
      }
      for (const fn of subscribed) if (fn) unsubscribers.push(fn);

      // 不管 listen 是否都注册成功，都做一次补读——listen 失败时它就是唯一
      // 的状态来源，listen 成功时它补上"emit 早于 listen"的时序窗口。
      const snap = await snapshotWithRetry();
      if (snap) {
        handleSnapshot(snap);
        if (snap.status === "unknown") {
          scheduleUnknownPoll();
        }
      }
    })();

    return () => {
      cancelled = true;
      clearUnknownPoll();
      for (const fn of unsubscribers) fn();
    };
  }, [startupFailure]);

  const retrySidecar = useCallback(async () => {
    setSidecarRestarting(true);
    try {
      const snap = await invokeCommand<SidecarLifecycleSnapshot>(CMD.SIDECAR_RESTART);
      setSidecarLifecycle(snap);
    } catch (err) {
      const message = CommandError.is(err) ? err.message : String(err);
      setSidecarLifecycle({
        status: "failed",
        code: CommandError.is(err) ? err.code : "SIDECAR_RESTART_FAILED",
        message,
        retryable: true,
      });
      logger.warn("[sidecar] restart command failed", err);
    } finally {
      setSidecarRestarting(false);
    }
  }, []);

  return { sidecarLifecycle, sidecarRestarting, retrySidecar };
}
