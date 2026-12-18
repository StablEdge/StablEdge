/**
 * 全量历史的占用计数：直接展示某条对话全量段的视图（对话视图、办公室会话、成员过程）
 * 挂载期间持有占用；最后一个占用释放后延时 `THREAD_HISTORY_RELEASE_DELAY_MS` 调
 * `releaseThreadHistory`，期间重新占用则取消。暂时不能释放（流式、落盘中等）时按同样的
 * 间隔重试，最多 `THREAD_HISTORY_RELEASE_MAX_ATTEMPTS` 次；超过次数或从没被视图占用过的全量历史
 * （发送、审批、计划续跑、手机伴侣等在后台水合的）由 `historySweep` 周期清扫兜底。
 * 延时到点时顺带回收没人看的渲染页（裁回尾页、限量），见 `renderPageTrim`。
 */
import { useEffect, useLayoutEffect } from "react";
import { currentAccountScopeGeneration } from "../../../platform/accountScope";
import { useChatStore } from "../../../stores/chatStore";
import { resetThreadHistorySweepForTest, startThreadHistorySweep } from "./historySweep";
import { dropRenderPages, reclaimIdleRenderPages, touchRenderPage } from "./renderPageTrim";

export const THREAD_HISTORY_RELEASE_DELAY_MS = 60_000;
export const THREAD_HISTORY_RELEASE_MAX_ATTEMPTS = 10;

const holds = new Map<string, number>();
const tailReaders = new Map<string, number>();
const restingAtTail = (id: string) =>
  Boolean(holds.get(id)) && holds.get(id) === tailReaders.get(id);
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelRelease(threadId: string) {
  const timer = timers.get(threadId);
  if (timer === undefined) return;
  clearTimeout(timer);
  timers.delete(threadId);
}

function scheduleRelease(threadId: string, attempt = 1) {
  cancelRelease(threadId);
  const generation = currentAccountScopeGeneration();
  const idle = () => !holds.get(threadId) && generation === currentAccountScopeGeneration();
  const timer = setTimeout(() => {
    timers.delete(threadId);
    if (!idle()) return;
    void useChatStore
      .getState()
      .releaseThreadHistory(threadId, idle)
      .then((result) => {
        if (!idle()) return;
        if (result === "busy" && attempt < THREAD_HISTORY_RELEASE_MAX_ATTEMPTS) {
          scheduleRelease(threadId, attempt + 1);
        }
        reclaimIdleRenderPages(isThreadHistoryManaged);
      });
  }, THREAD_HISTORY_RELEASE_DELAY_MS);
  timers.set(threadId, timer);
}

/** 有视图占用，或已安排了延时释放：周期清扫不插手。 */
export function isThreadHistoryManaged(threadId: string): boolean {
  return Boolean(holds.get(threadId)) || timers.has(threadId);
}

/** 占用某条对话的全量历史；返回解除占用的函数。 */
export function holdThreadHistory(threadId: string): () => void {
  holds.set(threadId, (holds.get(threadId) ?? 0) + 1);
  cancelRelease(threadId);
  touchRenderPage(threadId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    touchRenderPage(threadId);
    const left = (holds.get(threadId) ?? 1) - 1;
    if (left > 0) {
      holds.set(threadId, left);
      return;
    }
    holds.delete(threadId);
    scheduleRelease(threadId);
  };
}

/**
 * 不等延时，立刻释放这些对话的全量历史并删掉渲染页（「关闭空闲对话」用）。
 * 必须在标签关掉、视图卸载之后调：还有占用的跳过，释放不了（busy）的按原来的延时重试。
 */
export async function releaseThreadHistoryNow(threadIds: readonly string[]): Promise<void> {
  const free = threadIds.filter((id) => !holds.get(id));
  for (const id of free) cancelRelease(id);
  const results = await Promise.all(
    free.map((id) => useChatStore.getState().releaseThreadHistory(id, () => !holds.get(id))),
  );
  free.forEach((id, index) => {
    if (results[index] === "busy" && !holds.get(id)) scheduleRelease(id);
  });
  dropRenderPages(free, isThreadHistoryManaged);
}

export function useThreadHistoryHold(
  threadId: string | null | undefined,
  enabled = true,
  tailOnly = false,
) {
  useEffect(() => startThreadHistorySweep(isThreadHistoryManaged, restingAtTail), []);
  // 仅主聊天视图贴底时可降回尾页。其它使用方、翻页阅读和定位都持有硬占用。
  useLayoutEffect(() => {
    if (!threadId || !enabled || !tailOnly) return;
    tailReaders.set(threadId, (tailReaders.get(threadId) ?? 0) + 1);
    return () => {
      const count = (tailReaders.get(threadId) ?? 1) - 1;
      if (count) tailReaders.set(threadId, count);
      else tailReaders.delete(threadId);
    };
  }, [threadId, enabled, tailOnly]);
  useLayoutEffect(() => {
    if (!threadId || !enabled) return;
    return holdThreadHistory(threadId);
  }, [enabled, threadId]);
}

/** 仅测试用。 */
export function resetThreadHistoryHoldsForTest() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  holds.clear();
  tailReaders.clear();
  resetThreadHistorySweepForTest();
}
