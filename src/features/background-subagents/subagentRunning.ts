import type { ChatSegment, WorkerGroupData } from "../../entities/chat/types";
import { subagentThreadId, type SubagentTabMeta } from "../../entities/chat/workerTypes";
import type { BackgroundWorkerSummary } from "./backgroundSubagentStore";

/**
 * 子代理标签对应的 worker 是否还在跑：父对话的子代理卡片里找到它（实例线程或
 * worker 派生线程），卡片状态未结束、或后台轮询仍报告它在运行即为运行中。
 */
export function isSubagentTabRunning(
  tab: SubagentTabMeta,
  parentSegments: ChatSegment[] | undefined,
  polled: BackgroundWorkerSummary[] | undefined,
): boolean {
  // 用户在标签页里续聊的一轮不建卡片，只能看标签自己的 phase（worker_* 事件维护、不落库）。
  if (tab.phase === "running" || tab.phase === "waiting") return true;
  for (const segment of parentSegments ?? []) {
    if (segment.segType !== "worker_group") continue;
    const group = segment.metadata?.workerGroup as WorkerGroupData | undefined;
    for (const worker of group?.workers ?? []) {
      const matches =
        worker.instanceThreadId === tab.threadId || subagentThreadId(worker.id) === tab.threadId;
      if (!matches) continue;
      if (worker.status === "running" || worker.status === "pending") return true;
      if (polled?.some((job) => job.worker_id === worker.id)) return true;
    }
  }
  return false;
}
