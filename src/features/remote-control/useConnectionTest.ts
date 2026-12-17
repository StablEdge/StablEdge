/**
 * 「测试连接」的退路（UI 稿 11-06 H10）：宿主还没有按账号测试的命令，先重启连接器让当前凭据
 * 生效，再轮询整体状态和按账号问题码，最多约 10 秒：
 *
 * - 这个账号出现问题码，或连接器 failed → 失败（带码，界面出人话）；
 * - 连接器 healthy 且这个账号没有问题码，连续两次 → 成功；
 * - 到点还在 starting / backoff → 超时，提示去卡片上看后续状态。
 *
 * TODO(宿主): 补 `channel_account_test(provider, account_id)` 后换成一次真实探测，不再重启整个连接器。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { getAccountInboundStatus, getConnectorStatus, restartConnector } from "../../api/channel";
import { logger } from "../../platform/log";
import { channelFailureOf } from "./channelErrorHuman";
import { providerOfCode } from "./connectorProjection";

export const CONNECTION_TEST_TIMEOUT_MS = 10_000;
export const CONNECTION_TEST_POLL_MS = 1_000;
const HEALTHY_STREAK = 2;

export type ConnectionTestState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "ok" }
  | { phase: "fail"; code: string | null }
  | { phase: "timeout" };

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 一次轮询的判定；`null` 表示还没结论。 */
async function probe(provider: string, accountId: string): Promise<ConnectionTestState | null> {
  const [status, inbound] = await Promise.all([getConnectorStatus(), getAccountInboundStatus()]);
  const own = inbound.find((row) => row.provider === provider && row.account_id === accountId);
  if (own) return { phase: "fail", code: own.error_code };
  if (status?.state === "failed") {
    const owner = status.error_code ? providerOfCode(status.error_code) : null;
    if (!owner || owner === provider) return { phase: "fail", code: status.error_code ?? null };
  }
  if (status?.state === "degraded" && status.error_code) {
    if (providerOfCode(status.error_code) === provider) {
      return { phase: "fail", code: status.error_code };
    }
  }
  return status?.state === "healthy" ? { phase: "ok" } : null;
}

export interface ConnectionTestTarget {
  provider: string;
  accountId: string;
}

export function useConnectionTest(provider: string, accountId: string) {
  const [state, setState] = useState<ConnectionTestState>({ phase: "idle" });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /**
   * 跑一次测试并返回结论。`target` 给了就测它：向导里微信的账号 ID 是扫码确认后才知道的，
   * 调用方在建号之后把真实的 provider / account_id 交进来，不必等下一次渲染。
   */
  const run = useCallback(
    async (target?: ConnectionTestTarget): Promise<ConnectionTestState> => {
      const who = target ?? { provider, accountId };
      setState({ phase: "running" });
      const finish = (next: ConnectionTestState) => {
        if (alive.current) setState(next);
        return next;
      };
      try {
        await restartConnector();
        const deadline = Date.now() + CONNECTION_TEST_TIMEOUT_MS;
        let streak = 0;
        // 先看一次再等：连续两次健康才算成功，第一眼就看就能早一个间隔出结论。
        for (;;) {
          if (!alive.current) return { phase: "idle" };
          const verdict = await probe(who.provider, who.accountId);
          if (verdict?.phase === "fail") return finish(verdict);
          streak = verdict?.phase === "ok" ? streak + 1 : 0;
          if (streak >= HEALTHY_STREAK) return finish({ phase: "ok" });
          if (Date.now() + CONNECTION_TEST_POLL_MS > deadline) break;
          await wait(CONNECTION_TEST_POLL_MS);
        }
        return finish({ phase: "timeout" });
      } catch (reason) {
        logger.warn("[remote-control] connection test failed", reason);
        return finish({ phase: "fail", code: channelFailureOf(reason).code });
      }
    },
    [provider, accountId],
  );

  const reset = useCallback(() => setState({ phase: "idle" }), []);
  return { state, run, reset };
}
