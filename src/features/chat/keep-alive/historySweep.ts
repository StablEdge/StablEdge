/**
 * 全量历史的周期清扫：视图占用（`historyRelease`）只管直接展示全量段的视图。发送、审批、
 * 计划续跑、手机伴侣、重试等也会在后台把整条历史读进内存，它们不占用，用完也不
 * 安排释放；延时释放重试到上限后也会放弃。这里每隔 `THREAD_HISTORY_SWEEP_INTERVAL_MS`
 * 扫一遍：已放行保存、无人占用（或只有贴底窗口占用大历史），并且整整一个间隔内段数组没变过
 * （没人在写）的对话，调 `releaseThreadHistory`。是否能释放仍由它判断（流式、落盘中、子代理
 * 运行中等一律 busy），busy 的下一轮再试，不计次、不放弃。
 *
 * 由 `useThreadHistoryHold` 按使用方计数启停（工作区和岛形态的对话视图都用它）；「是否已由视图
 * 占用管理」由它注入，避免两个模块互相引用。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import { isThreadHydrated } from "../../../stores/chatHydrationGate";
import { CHAT_RENDER_PAGE_SEGMENT_LIMIT } from "../render-window/constants";
import { reclaimIdleRenderPages } from "./renderPageTrim";

export const THREAD_HISTORY_SWEEP_INTERVAL_MS = 30_000;
const WINDOW_RELEASE_THRESHOLD = CHAT_RENDER_PAGE_SEGMENT_LIMIT * 8;

/** 只追踪上轮的引用身份，不能因清扫本身拖住已释放的全部正文。 */
let lastSeen = new WeakMap<ChatSegment[], string>();
let users = 0;
let interval: ReturnType<typeof setInterval> | undefined;
let sweeping: Promise<void> | null = null;
let isManaged: (threadId: string) => boolean = () => false;
let tailOnly: (threadId: string) => boolean = () => false;

async function sweepOnce(): Promise<void> {
  const previous = lastSeen;
  const seen = new WeakMap<ChatSegment[], string>();
  lastSeen = seen;
  // 仅保留 id 跨越 await，轮到该对话再读当前状态，避免握住其它已释放的数组。
  for (const threadId of Object.keys(useChatStore.getState().segmentsByThread)) {
    if (lastSeen !== seen) return;
    const segments = useChatStore.getState().segmentsByThread[threadId];
    if (!segments || !isThreadHydrated(threadId)) continue;
    const eligible = () =>
      !isManaged(threadId) || (segments.length >= WINDOW_RELEASE_THRESHOLD && tailOnly(threadId));
    if (!eligible()) continue;
    seen.set(segments, threadId);
    if (previous.get(segments) !== threadId) continue;
    const result = await useChatStore
      .getState()
      .releaseThreadHistory(threadId, () => lastSeen === seen && eligible())
      .catch(() => "busy" as const);
    if (result !== "busy") seen.delete(segments);
  }
  if (lastSeen !== seen) return;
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

/** 开始周期清扫；只有明确允许的贴底大窗口可在占用中降级。返回停止函数。 */
export function startThreadHistorySweep(
  managed: (threadId: string) => boolean,
  atTail: (threadId: string) => boolean = () => false,
): () => void {
  isManaged = managed;
  tailOnly = atTail;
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
    lastSeen = new WeakMap();
  };
}

/** 仅测试用。 */
export function resetThreadHistorySweepForTest(): void {
  clearInterval(interval);
  interval = undefined;
  users = 0;
  sweeping = null;
  isManaged = () => false;
  tailOnly = () => false;
  lastSeen = new WeakMap();
}
