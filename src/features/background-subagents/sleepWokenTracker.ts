/**
 * 本会话内「到点唤醒」的 sleep：轮询快照替换在跑名单时，kind=sleep 的项过了唤醒时刻才消失，
 * 说明计时器已触发（轮内送达不落库，前端只能在这里记下）；唤醒时刻之前消失的是用户点了 ✕，不记。
 * 只存内存，不持久化：刷新或重启后由唤醒记录（新开一轮的送达段）补判。
 */
import type { BackgroundWorkerSummary } from "./backgroundWorkerSummary";
import { SLEEP_JOB_KIND } from "./terminalBackground";

/** 对话 → 本会话内已到点唤醒的 sleep worker_id。 */
export type WokenSleeps = Record<string, readonly string[]>;

/** sleep 登记的 `shell_id` 存唤醒时刻（epoch 毫秒）；读不出时返回 NaN。 */
export function sleepJobWakeAtMs(job: BackgroundWorkerSummary): number {
  return Number(job.shell_id);
}

/** 对比新旧在跑名单，把过了唤醒时刻才消失的 sleep 记进 `woken`；没有新增时原样返回。 */
export function noteWokenSleeps(
  woken: WokenSleeps,
  threadId: string,
  previous: readonly BackgroundWorkerSummary[] | undefined,
  next: readonly BackgroundWorkerSummary[],
  now: number = Date.now(),
): WokenSleeps {
  const remaining = new Set(next.map((job) => job.worker_id));
  const known = woken[threadId] ?? [];
  const fired = (previous ?? [])
    .filter((job) => job.kind === SLEEP_JOB_KIND && !remaining.has(job.worker_id))
    .filter((job) => now >= sleepJobWakeAtMs(job) && !known.includes(job.worker_id))
    .map((job) => job.worker_id);
  return fired.length > 0 ? { ...woken, [threadId]: [...known, ...fired] } : woken;
}
