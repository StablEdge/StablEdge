/**
 * 子代理卡片 / 等待提示条上的「停止」。
 *
 * sidecar 只在进程内存里登记正在跑的子代理：应用崩溃或 sidecar 重启后，库里的卡片还停在
 * running，停止请求只会得到 `not_running`。这时卡片要就地收尾成「已中止」并落库，否则它
 * 永远显示运行中、提示条一直「正在等待」、对话也不能释放。
 *
 * 只在 sidecar 确认它不在跑时才收尾：刚跑完、worker_done 还没送到的后台子代理，以及主流里
 * 还在沙箱队列中的子代理也会回 `not_running`，先收尾会让随后到达的真结论被当成重复帧丢掉。
 */
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useBackgroundSubagentStore } from "./backgroundSubagentStore";
import {
  canonicalSegments,
  probeWorkerLiveness,
  saveThread,
  settleWorkerCancelled,
  unfinishedWorkerIds,
} from "./workerLiveness";

/** `agent_cancel_subagent` 的结果：子任务已不在 sidecar 里运行。 */
export const SUBAGENT_CANCEL_NOT_RUNNING = "not_running";

/**
 * 停止的结果：`cancelling` 已请求中止，等 worker_done 收尾；`settled` 残留卡片已就地收尾；
 * `unconfirmed` sidecar 说它不在跑，但还确认不了它已结束（卡片复位并提示）。
 */
export type StopOutcome = "cancelling" | "settled" | "unconfirmed";

/**
 * 停止链路每一步（取消请求、水合历史、存活探测）的上限，也是「已请求中止后等 worker_done」的
 * 时长。任何一步挂住，按钮都会永远停在「正在中止…」。
 */
export const SUBAGENT_STOP_TIMEOUT_MS = 10_000;

export class SubagentStopTimeout extends Error {
  constructor(step: string) {
    super(`subagent stop step timed out: ${step}`);
    this.name = "SubagentStopTimeout";
  }
}

function withStopTimeout<T>(task: Promise<T>, step: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SubagentStopTimeout(step)), SUBAGENT_STOP_TIMEOUT_MS);
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}

async function confirmedGone(threadId: string, workerId: string): Promise<boolean> {
  try {
    const liveness = await withStopTimeout(probeWorkerLiveness(threadId), "probe");
    if (liveness) return !liveness.streamActive && !liveness.alive.has(workerId);
  } catch (error) {
    logger.warn("subagent liveness probe failed:", error);
  }
  // 旧版 sidecar 或探测失败：退回后台轮询的结果。
  const polled = useBackgroundSubagentStore.getState().byThread[threadId]?.running ?? [];
  return !polled.some((job) => job.worker_id === workerId);
}

/** 卡片还显示运行中、但 sidecar 已没有它时，把卡片收尾为已中止并落库；返回是否收尾。 */
export async function settleOrphanedWorker(threadId: string, workerId: string): Promise<boolean> {
  let segments: Awaited<ReturnType<typeof canonicalSegments>>;
  try {
    segments = await withStopTimeout(canonicalSegments(threadId), "hydrate");
  } catch (error) {
    logger.warn(
      `[subagent-stop] 水合历史失败，不收尾 thread=${threadId} worker=${workerId}:`,
      error,
    );
    return false;
  }
  if (!segments || !unfinishedWorkerIds(segments).includes(workerId)) return false;
  if (!(await confirmedGone(threadId, workerId))) {
    logger.warn(
      `[subagent-stop] sidecar 已无此子任务，但确认不了已结束（主流仍登记或仍在存活表） thread=${threadId} worker=${workerId}`,
    );
    return false;
  }
  if (!settleWorkerCancelled(threadId, workerId)) return false;
  saveThread(threadId);
  return true;
}

/** 请求中止；sidecar 回 `not_running` 时就地收尾残留卡片。请求失败照常抛出。 */
export async function stopSubagent(threadId: string, workerId: string): Promise<StopOutcome> {
  const state = await withStopTimeout(
    invokeCmd(CMD.AGENT_CANCEL_SUBAGENT, { threadId, workerId }),
    "cancel",
  );
  logger.info(
    `[subagent-stop] 中止请求 thread=${threadId} worker=${workerId} state=${String(state)}`,
  );
  if (state !== SUBAGENT_CANCEL_NOT_RUNNING) return "cancelling";
  return (await settleOrphanedWorker(threadId, workerId)) ? "settled" : "unconfirmed";
}

/** 已请求中止、却迟迟等不到 worker_done：向 sidecar 对账，确认不在跑就本地收尾。 */
export async function reconcileStoppingWorker(
  threadId: string,
  workerId: string,
): Promise<Exclude<StopOutcome, "cancelling">> {
  logger.warn(
    `[subagent-stop] 已请求中止但 ${SUBAGENT_STOP_TIMEOUT_MS}ms 内未收到 worker_done，对账 thread=${threadId} worker=${workerId}`,
  );
  return (await settleOrphanedWorker(threadId, workerId)) ? "settled" : "unconfirmed";
}
