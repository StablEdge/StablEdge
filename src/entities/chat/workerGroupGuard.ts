/**
 * 子代理卡片（`worker_group` 段）的取值兜底（前端空值审查 C1）：旧数据、半截落盘或结构变了的帧里
 * `metadata.workerGroup` 可能缺 `workers`，原来的 `group?.workers.some(...)` 会直接抛错。
 */
import { isRecord } from "../../shared/text/payloadText";
import type { WorkerGroupData, WorkerInfo } from "./workerTypes";

/** 卡片上的 worker 列表：缺失或不是数组时返回 []，并丢掉不是对象的项。 */
export function workersOf(group: unknown): WorkerInfo[] {
  if (!isRecord(group) || !Array.isArray(group.workers)) return [];
  return group.workers.filter((worker: unknown): worker is WorkerInfo => isRecord(worker));
}

/** 段 metadata 里的 worker 分组，`workers` 保证是数组；不是对象时返回 undefined。 */
export function workerGroupOf(metadata: unknown): WorkerGroupData | undefined {
  const group = isRecord(metadata) ? metadata.workerGroup : undefined;
  if (!isRecord(group)) return undefined;
  return {
    ...(group as unknown as WorkerGroupData),
    workers: workersOf(group),
    allDone: group.allDone === true,
  };
}
