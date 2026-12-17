/**
 * 已发出的定时轮的看守：登记为对话的「运行中定时轮」（定时行、停止按钮、无人值守提示读取），
 * 本轮流结束时按 `runOutcome.ts` 判结局；超过运行上限先记失败再中止本轮。用户在定时行上点停止
 * 记一次取消标记，流结束时结算为 cancelled。
 */
import type { ThreadScheduleRunDto } from "../../generated/commands";
import { streamRootTurnId } from "../../entities/chat/userSteer";
import { logger } from "../../platform/log";
import { requestAbortStream } from "../../stores/chatActions/streamRecovery";
import { useChatStore } from "../../stores/chatStore";
import type { ThreadStreamRuntime } from "../../stores/chatState";
import { RUN_OUTCOME, SCHEDULE_ERROR_CODE, SCHEDULE_RUN_TIMEOUT_MS } from "./constants";
import type { RunSettlement } from "../../platform/threadSchedule";
import { settlementOfTurn } from "./runOutcome";
import { useThreadScheduleStore } from "./threadScheduleStore";

/** 用户在定时行上点了停止的运行。 */
const cancelRequested = new Set<string>();
/** 在看守的定时轮：run id → 撤掉订阅与计时（不结算）。 */
const watchers = new Map<string, () => void>();

/** 定时行上的停止：中止本轮，流结束时结算为 cancelled。 */
export function stopScheduledRun(threadId: string): void {
  const active = useThreadScheduleStore.getState().activeRunByThread[threadId];
  if (!active) return;
  cancelRequested.add(active.runId);
  useChatStore.getState().stopStreaming(threadId, "user_stop");
}

export function watchScheduledRun(
  threadId: string,
  run: ThreadScheduleRunDto,
  runtime: ThreadStreamRuntime,
  onEnd: (settlement: RunSettlement) => void,
): void {
  const rootTurnId = streamRootTurnId(runtime.turnId) ?? runtime.turnId;
  useThreadScheduleStore.getState().setActiveRun(threadId, {
    runId: run.id,
    scheduleId: run.schedule_id,
    title: run.title_snapshot,
    delayed: run.delayed,
    streamId: runtime.streamId,
    startedAt: Date.now(),
  });
  let done = false;
  const dispose = () => {
    done = true;
    unsubscribe();
    clearTimeout(timer);
    watchers.delete(run.id);
  };
  const end = (settlement: RunSettlement) => {
    if (done) return;
    dispose();
    cancelRequested.delete(run.id);
    const store = useThreadScheduleStore.getState();
    if (store.activeRunByThread[threadId]?.runId === run.id) store.setActiveRun(threadId, null);
    onEnd(settlement);
  };
  const check = () => {
    const chat = useChatStore.getState();
    if (chat.streamingByThread[threadId]?.streamId === runtime.streamId) return;
    end(
      settlementOfTurn({
        segments: chat.segmentsByThread[threadId] ?? [],
        rootTurnId,
        streamId: runtime.streamId,
        errorNotice: chat.errorNoticeByThread[threadId],
        cancelled: cancelRequested.has(run.id),
      }),
    );
  };
  const timeout = () => {
    end({ outcome: RUN_OUTCOME.FAILED, errorCode: SCHEDULE_ERROR_CODE.RUN_TIMEOUT });
    void requestAbortStream(runtime.streamId, threadId).catch((error) =>
      logger.warn(`[schedule] 超时中止失败 thread=${threadId}:`, error),
    );
  };
  const unsubscribe = useChatStore.subscribe(check);
  const timer = setTimeout(timeout, SCHEDULE_RUN_TIMEOUT_MS);
  watchers.set(run.id, dispose);
  check();
}

export function resetRunWatcherForTests(): void {
  for (const dispose of [...watchers.values()]) dispose();
  cancelRequested.clear();
}
