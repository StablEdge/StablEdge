/**
 * 全量历史的周期清扫：视图占用（`historyRelease`）只管直接展示全量段的视图。发送、审批、
 * 计划续跑、手机伴侣、查找、重试等也会在后台把整条历史读进内存，它们不占用，用完也不
 * 安排释放；延时释放重试到上限后也会放弃。这里每隔 `THREAD_HISTORY_SWEEP_INTERVAL_MS`
 * 扫一遍：已放行保存、没有视图占用、没有待执行的延时释放，并且整整一个间隔内段数组没变过
 * （没人在写）的对话，调 `releaseThreadHistory`。是否能释放仍由它判断（流式、落盘中、子代理
 * 运行中等一律 busy），busy 的下一轮再试，不计次、不放弃。
 *
 * 由 `useThreadHistoryHold` 按使用方计数启停（工作区和岛形态的对话视图都用它）；「是否已由视图
 * 占用管理」由它注入，避免两个模块互相引用。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import { isThreadHydrated } from "../../../stores/chatHydrationGate";
import { reclaimIdleRenderPages } from "./renderPageTrim";

export const THREAD_HISTORY_SWEEP_INTERVAL_MS = 180_000;

/** 上一轮看到的段数组；同一引用连续两轮出现才算这一个间隔里没人写过。 */
const lastSeen = new Map<string, ChatSegment[]>();
let users = 0;
let interval: ReturnType<typeof setInterval> | undefined;
let sweeping: Promise<void> | null = null;
let isManaged: (threadId: string) => boolean = () => false;

async function sweepOnce(): Promise<void> {
  const { segmentsByThread, releaseThreadHistory } = useChatStore.getState();
  for (const threadId of [...lastSeen.keys()]) {
    if (segmentsByThread[threadId] !== lastSeen.get(threadId)) lastSeen.delete(threadId);
  }
  for (const [threadId, segments] of Object.entries(segmentsByThread)) {
    if (!isThreadHydrated(threadId) || isManaged(threadId)) {
      lastSeen.delete(threadId);
      continue;
    }
    if (lastSeen.get(threadId) !== segments) {
      lastSeen.set(threadId, segments);
      continue;
    }
    // 逐条串行释放，不一次打出一串读页 IPC；异常当 busy，下一轮再试。
    const result = await releaseThreadHistory(threadId).catch(() => "busy" as const);
    if (result !== "busy") lastSeen.delete(threadId);
  }
  // 全量段释放时会把渲染页换成尾页；没水合过、只翻过页的对话在这里裁。
  reclaimIdleRenderPages(isManaged);
}

/** 扫一遍；上一遍还没扫完时复用它。 */
export function sweepThreadHistories(): Promise<void> {
  if (!sweeping) {
    sweeping = sweepOnce().finally(() => {
      sweeping = null;
    });
  }
  return sweeping;
}

/** 开始周期清扫（按使用方计数）；`managed` 为真的对话不清扫。返回停止函数。 */
export function startThreadHistorySweep(managed: (threadId: string) => boolean): () => void {
  isManaged = managed;
  users += 1;
  if (users === 1) {
    interval = setInterval(() => void sweepThreadHistories(), THREAD_HISTORY_SWEEP_INTERVAL_MS);
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    users -= 1;
    if (users > 0) return;
    clearInterval(interval);
    interval = undefined;
    lastSeen.clear();
  };
}

/** 仅测试用。 */
export function resetThreadHistorySweepForTest(): void {
  clearInterval(interval);
  interval = undefined;
  users = 0;
  sweeping = null;
  isManaged = () => false;
  lastSeen.clear();
}
