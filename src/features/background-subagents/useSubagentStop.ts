/**
 * 子代理「停止」按钮的本地状态机，卡片与输入框上方的提示条共用。
 *
 * - `stopping`：请求已发出；sidecar 回 `cancelling` 后仍保持，等 worker_done 让按钮消失；
 * - 等了 `SUBAGENT_STOP_TIMEOUT_MS` 还没等到，就向 sidecar 对账：确认不在跑就本地收尾，
 *   否则复位为 `unconfirmed`——不能一直停在「正在中止…」；
 * - `failed`：请求失败或超时。卸载 / 子代理已结束时清掉对账定时器。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { logger } from "../../platform/log";
import {
  reconcileStoppingWorker,
  stopSubagent,
  SUBAGENT_STOP_TIMEOUT_MS,
  type StopOutcome,
} from "./stopSubagent";

/** `unconfirmed`：sidecar 说它不在跑，但还确认不了已结束（如主流还在），按钮复位并提示。 */
export type SubagentStopState = "idle" | "stopping" | "failed" | "unconfirmed";

function settledState(outcome: Exclude<StopOutcome, "cancelling">): SubagentStopState {
  return outcome === "settled" ? "idle" : "unconfirmed";
}

export function useSubagentStop(
  threadId: string | null | undefined,
  workerId: string,
  running: boolean,
): { stop: SubagentStopState; requestStop: () => Promise<void> } {
  const [stop, setStop] = useState<SubagentStopState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  const clearTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  useEffect(() => {
    if (!running) clearTimer();
  }, [running, clearTimer]);

  const update = useCallback((next: SubagentStopState) => {
    if (mounted.current) setStop(next);
  }, []);

  const requestStop = useCallback(async () => {
    if (!threadId) return;
    clearTimer();
    update("stopping");
    let next: SubagentStopState = "failed";
    try {
      const outcome = await stopSubagent(threadId, workerId);
      if (outcome !== "cancelling") {
        next = settledState(outcome);
        return;
      }
      next = "stopping";
      timer.current = setTimeout(() => {
        timer.current = null;
        void reconcileStoppingWorker(threadId, workerId)
          .then((settled) => update(settledState(settled)))
          .catch((error) => {
            logger.warn(`[subagent-stop] 对账失败 worker=${workerId}:`, error);
            update("failed");
          });
      }, SUBAGENT_STOP_TIMEOUT_MS);
    } catch (error) {
      logger.warn(`[subagent-stop] 中止失败 worker=${workerId}:`, error);
    } finally {
      update(next);
    }
  }, [threadId, workerId, clearTimer, update]);

  return { stop, requestStop };
}
