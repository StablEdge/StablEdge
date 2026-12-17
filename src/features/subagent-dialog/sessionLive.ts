/**
 * 本次运行里亲眼见过的子代理状态（方案 A：打开标签时回填 phase）。
 *
 * 标签的 phase 只由 worker_* 帧维护、不落库；标签状态不在时（关掉后重开、派出时没有标签、
 * 标签状态被清过）打开标签只能从卡片回填能力，没有 phase 就一直只读，正在跑的子代理插不了话。
 * 卡片上的 phase 会落库、可能早已过时，不能用；这里只记本次运行收到过的帧：派出 → running，
 * worker_state 的 running / waiting / idle 原样记，这一轮结束（worker_done）就删掉，已挂起可续聊
 * 的（idle）不被迟到或重复的 done 降级。应用重启后集合为空，行为与原来一致。
 */
import type { SubagentPhase } from "../../entities/chat/types";

const ENDED: SubagentPhase = "ended";
const IDLE: SubagentPhase = "idle";
const RUNNING: SubagentPhase = "running";

const live = new Map<string, SubagentPhase>();

/** worker_spawned：这一轮从运行中开始；后台回放重发的 spawned 不覆盖之后帧记下的状态。 */
export function noteWorkerSpawned(workerId: string): void {
  if (workerId && !live.has(workerId)) live.set(workerId, RUNNING);
}

/** worker_state 带 phase / worker_done（`ended`）到达时更新。 */
export function noteWorkerPhase(workerId: string, phase: SubagentPhase): void {
  if (!workerId) return;
  if (phase !== ENDED) {
    live.set(workerId, phase);
    return;
  }
  if (live.get(workerId) !== IDLE) live.delete(workerId);
}

/** 本次运行里这个 worker 的最新状态；没见过或这一轮已结束时为 `undefined`。 */
export function livePhaseThisSession(workerId: string | undefined): SubagentPhase | undefined {
  return workerId ? live.get(workerId) : undefined;
}

export function resetSessionLiveForTests(): void {
  live.clear();
}
