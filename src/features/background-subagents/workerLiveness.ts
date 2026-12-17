/**
 * 子代理卡片的存活对账：sidecar 只在进程内存里登记正在跑的子图，崩溃或重启后库里的卡片还停在
 * running，但已经没有任何东西会给它发 worker_done。这里向 sidecar 要本进程的存活信息，并把确认
 * 已不在跑的卡片收尾为「已中止」。
 *
 * 历史按分页载入时 `segmentsByThread` 是空的（只有 `renderPagesByThread`），收尾前必须先完整水合，
 * 否则改动落不了库，下次载入卡片又回到 running。
 */
import type { ChatSegment, WorkerGroupData } from "../../entities/chat/types";
import { captureAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { scheduleSave } from "../../stores/chatPersistence";
import { useChatStore } from "../../stores/chatStore";
import { handleWorkerDone } from "../../stores/streamHandlers/streamWorkers";
import { findWorker, findWorkerTurnId } from "./backgroundSubagentEvents";

/** poll 快照里本进程的存活信息；键与 sidecar `worker_routes.POLL_LIVE_*` 一致。 */
export const POLL_LIVE_KEY = "live";
export const POLL_LIVE_STREAM_KEY = "stream_active";
export const POLL_LIVE_WORKERS_KEY = "workers";
/** 探测用 u32 上限做游标：sidecar 不回放任何事件，也不碰后台轮询器自己的游标。 */
const LIVE_PROBE_CURSOR = 0xffff_ffff;
const LIVE_PROBE_WAIT_MS = 0;

export interface WorkerLiveness {
  /** 该对话还有主流登记着：它派的子代理可能还在沙箱队列里、没登记到运行表，不能判孤儿。 */
  streamActive: boolean;
  /** 本进程里还在跑的子图与后台任务。 */
  alive: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnfinished(status: string): boolean {
  return status === "running" || status === "pending";
}

/** 向 sidecar 要存活信息；旧版 sidecar 的快照里没有 `live`，返回 null（调用方不收尾）。 */
export async function probeWorkerLiveness(threadId: string): Promise<WorkerLiveness | null> {
  const raw: unknown = await invokeCmd(CMD.AGENT_WORKERS_POLL, {
    threadId,
    cursor: LIVE_PROBE_CURSOR,
    waitMs: LIVE_PROBE_WAIT_MS,
  });
  if (!isRecord(raw)) return null;
  const live = raw[POLL_LIVE_KEY];
  if (!isRecord(live)) return null;
  const alive = new Set<string>();
  const workers = live[POLL_LIVE_WORKERS_KEY];
  if (Array.isArray(workers)) {
    for (const id of workers) if (typeof id === "string") alive.add(id);
  }
  if (Array.isArray(raw.running)) {
    for (const job of raw.running) {
      if (isRecord(job) && typeof job.worker_id === "string") alive.add(job.worker_id);
    }
  }
  return { streamActive: live[POLL_LIVE_STREAM_KEY] === true, alive };
}

/** 卡片上还没结束的子任务 id。 */
export function unfinishedWorkerIds(segments: ChatSegment[]): string[] {
  const ids: string[] = [];
  for (const segment of segments) {
    if (segment.segType !== "worker_group") continue;
    const group = segment.metadata?.workerGroup as WorkerGroupData | undefined;
    for (const worker of group?.workers ?? []) {
      if (isUnfinished(worker.status)) ids.push(worker.id);
    }
  }
  return ids;
}

/** 收尾要改完整历史并落库：分页载入后还没水合的对话先水合。返回完整历史（拿不到为 undefined）。 */
export async function canonicalSegments(threadId: string): Promise<ChatSegment[] | undefined> {
  if (!useChatStore.getState().segmentsByThread[threadId]) {
    await useChatStore.getState().ensureThreadHydrated(threadId);
  }
  return useChatStore.getState().segmentsByThread[threadId];
}

/** 把一张还没结束的卡片收尾为已中止（不落库，调用方统一 scheduleSave）；返回是否改了。 */
export function settleWorkerCancelled(threadId: string, workerId: string): boolean {
  const segments = useChatStore.getState().segmentsByThread[threadId];
  if (!segments) return false;
  const worker = findWorker(segments, workerId);
  if (!worker || !isUnfinished(worker.status)) return false;
  const turnId = findWorkerTurnId(segments, workerId);
  if (!turnId) return false;
  handleWorkerDone(
    { worker_id: workerId, success: false, cancelled: true, answer: "" },
    {
      threadId,
      assistantTurnId: turnId,
      scopeToken: captureAccountScopeToken() ?? undefined,
      get: useChatStore.getState,
      set: useChatStore.setState,
      scheduleSave,
    },
  );
  return true;
}

export function saveThread(threadId: string): void {
  scheduleSave(threadId, useChatStore.getState().segmentsByThread[threadId] || []);
}
