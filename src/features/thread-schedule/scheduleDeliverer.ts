/**
 * 对话定时投递：宿主到点把运行记为 queued（`thread_schedule_run_changed`）后，本窗口认领、
 * 以 `systemOrigin=scheduled_task` + 无人值守发一轮，等这一轮结束再结算。
 *
 * - 只在两轮之间投：沿用 `createDeliveryLoop`（`peer-inbox/deliveryLoop.ts`），对话正忙就等，
 *   用户这一轮结束后再发。循环以「投递对话」为键：去原对话的用 `source_thread_id`；去新对话的
 *   在循环外先认领（宿主认领时建对话，返回 `exec_thread_id`），已认领的运行挂到新对话名下再起循环。
 * - 认领后对话又忙起来（含发送撞上 `THREAD_STREAM_ACTIVE`）：保留认领，等两轮之间再发；持有超过
 *   `SCHEDULE_CLAIM_HOLD_MAX_MS` 或窗口要关时结算 `released`（宿主放回 queued、清租约）。
 * - 发送带 `schedule_run_id`；宿主回 `THREAD_SCHEDULE_RUN_NOT_CLAIMED`（认领已不归本进程）就丢掉本地认领、
 *   不结算、不弹错误条，只在 host.log 记一条 info；其余拒发记 failed 并带宿主错误码。流登记成功后宿主自己把运行改成 running。
 * - 发出后看守这一轮：流结束按 `runOutcome.ts` 判结局；超过 30 分钟中止本轮并记失败。
 *   结算本地去重，重复事件按运行 id 去重。
 * - 触发：运行入队事件、启动时、窗口获得焦点时各拉一次 `thread_schedule_pending`。
 * - 定时轮的系统通知不在这里发（由任务中心收件箱侧在运行终态时统一发）。
 */
import type { ThreadScheduleRunDto } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { CommandError } from "../../platform/invoke";
import { listenHostEvent } from "../../platform/listen";
import { FRONTEND_LOG_LEVEL } from "../../platform/frontendLogConstants";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import type { ThreadStreamRuntime } from "../../stores/chatState";
import {
  createDeliveryLoop,
  DELIVERY_OUTCOME,
  type DeliveryOutcome,
  outcomeOf,
  sendSystemTurn,
  settleWithRetry,
  threadOrHostBusy,
} from "../peer-inbox/deliveryLoop";
import { onThreadsBecameIdle } from "../peer-inbox/idleWatch";
import {
  claimRun,
  fetchPendingRuns,
  settleRun,
  type RunSettlement,
} from "../../platform/threadSchedule";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../chat/system-turn/constants";
import {
  RUN_OUTCOME,
  RUN_STATUS,
  SCHEDULE_CLAIM_HOLD_MAX_MS,
  SCHEDULE_ERROR_CODE,
  SCHEDULE_LOG_FIELD,
  SCHEDULE_TARGET,
} from "./constants";
import { scheduleProfileOf } from "./scheduleGuards";
import { resetRunWatcherForTests, watchScheduledRun } from "./runWatcher";
import { scheduledDisplayContent } from "./scheduledTurnText";
import { loadThreadSchedules, useThreadScheduleStore } from "./threadScheduleStore";

const LABEL = "thread schedule";

/** 已认领、还没发出的运行（按投递对话）。 */
const claimedByThread = new Map<string, ThreadScheduleRunDto[]>();
/** 已到点、待认领的去原对话运行（按原对话）。 */
const pendingByThread = new Map<string, ThreadScheduleRunDto[]>();
/** 已处理过（认领落空 / 已发出）的运行：重复事件不再处理。 */
const handled = new Set<string>();
/** 正在循环外认领的去新对话运行。 */
const claiming = new Set<string>();
/** 已结算的运行：只结算一次。 */
const settledRuns = new Set<string>();
/** 已认领、未发出运行的持有计时（run id → timer）：对话一直忙到上限就放回队列。 */
const holdTimers = new Map<string, ReturnType<typeof setTimeout>>();

function queued(scheduleId: string, delayed: boolean | null): void {
  useThreadScheduleStore.getState().setQueued(scheduleId, delayed);
}

function markHandled(run: ThreadScheduleRunDto): void {
  handled.add(run.id);
  queued(run.schedule_id, null);
}

async function finish(runId: string, settlement: RunSettlement): Promise<void> {
  if (settledRuns.has(runId)) return;
  settledRuns.add(runId);
  await settleWithRetry(LABEL, () => settleRun(runId, settlement));
}

/** 原对话已删除：这条运行再也投不了，标记处理过、不再认领。 */
function isTargetMissing(error: unknown): boolean {
  return CommandError.is(error) && error.code === SCHEDULE_ERROR_CODE.TARGET_MISSING;
}

/** 认领一条运行；落空（别的窗口已认领 / 原对话已删）返回 null，瞬时错误抛出。 */
async function claim(run: ThreadScheduleRunDto): Promise<ThreadScheduleRunDto | null> {
  try {
    const result = await claimRun(run.id);
    if (result.claimed && result.run) return result.run;
  } catch (error) {
    if (!isTargetMissing(error)) throw error;
  }
  markHandled(run);
  return null;
}

function addClaimed(threadId: string, run: ThreadScheduleRunDto): void {
  const list = claimedByThread.get(threadId) ?? [];
  if (!list.some((item) => item.id === run.id)) claimedByThread.set(threadId, [...list, run]);
  if (holdTimers.has(run.id)) return;
  holdTimers.set(
    run.id,
    setTimeout(() => release(threadId, run), SCHEDULE_CLAIM_HOLD_MAX_MS),
  );
}

function removeClaimed(threadId: string, runId: string): void {
  const rest = (claimedByThread.get(threadId) ?? []).filter((item) => item.id !== runId);
  if (rest.length) claimedByThread.set(threadId, rest);
  else claimedByThread.delete(threadId);
  clearTimeout(holdTimers.get(runId));
  holdTimers.delete(runId);
}

/** 放回队列（`released` 不是终态，不进 `settledRuns`）：宿主重发 queued 后照常重新认领。 */
function release(threadId: string, run: ThreadScheduleRunDto): void {
  removeClaimed(threadId, run.id);
  queued(run.schedule_id, null);
  void settleWithRetry(LABEL, () => settleRun(run.id, { outcome: RUN_OUTCOME.RELEASED }));
}

/** 窗口要关：已认领、还没发出的运行全部放回队列。 */
export function releaseClaimedRuns(): void {
  for (const [threadId, runs] of [...claimedByThread]) {
    for (const run of runs) release(threadId, run);
  }
}

/** 这个对话下一条要发的运行：先发已认领的，再认领排队的。 */
async function takeRun(threadId: string): Promise<ThreadScheduleRunDto | null> {
  const ready = claimedByThread.get(threadId)?.[0];
  if (ready) return ready;
  const pending = pendingByThread.get(threadId) ?? [];
  while (pending.length > 0) {
    const run = pending[0];
    const claimed = handled.has(run.id) ? null : await claim(run);
    pending.shift();
    if (claimed) {
      addClaimed(threadId, claimed);
      return claimed;
    }
  }
  pendingByThread.delete(threadId);
  return null;
}

async function sendRun(threadId: string, run: ThreadScheduleRunDto): Promise<DeliveryOutcome> {
  // 投递前对话是空闲的：发送后第一条写进 `streamingByThread` 的就是本轮。
  let runtime: ThreadStreamRuntime | undefined;
  const stopWatching = useChatStore.subscribe((state) => {
    runtime ??= state.streamingByThread[threadId];
  });
  const result = await sendSystemTurn(threadId, {
    content: run.prompt_snapshot,
    displayContent: scheduledDisplayContent(run.title_snapshot, run.prompt_snapshot, run.delayed),
    systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK,
    unattended: true,
    unattendedProfile: scheduleProfileOf(run.permission_profile),
    scheduleRunId: run.id,
  }).finally(stopWatching);
  runtime ??= useChatStore.getState().streamingByThread[threadId];
  const outcome = outcomeOf(result);
  // 撞上活动流：保留认领，等两轮之间再发（持有到上限由计时器放回队列）。
  if (outcome === DELIVERY_OUTCOME.BUSY) return outcome;
  const hostCode = result.kind === "rejected" ? result.errorCode : undefined;
  if (hostCode === SCHEDULE_ERROR_CODE.RUN_NOT_CLAIMED) {
    // 认领已不归本进程（租约过期被回收 / 别处认领）：只丢本地认领、不结算，不计失败，接着看下一条。
    // 发送层已静默（不弹错误条），这里只留诊断日志。
    logger.hostTrace(FRONTEND_LOG_LEVEL.INFO, `${LABEL} run not claimed, dropped local claim`, {
      [SCHEDULE_LOG_FIELD.SCHEDULE_ID]: run.schedule_id,
      [SCHEDULE_LOG_FIELD.RUN_ID]: run.id,
      [SCHEDULE_LOG_FIELD.THREAD_ID]: threadId,
      [SCHEDULE_LOG_FIELD.ERROR_CODE]: hostCode,
    });
    removeClaimed(threadId, run.id);
    queued(run.schedule_id, null);
    return DELIVERY_OUTCOME.DELIVERED;
  }
  removeClaimed(threadId, run.id);
  markHandled(run);
  if (outcome === DELIVERY_OUTCOME.REJECTED) {
    const errorCode = hostCode || SCHEDULE_ERROR_CODE.RUN_INTERRUPTED;
    void finish(run.id, { outcome: RUN_OUTCOME.FAILED, errorCode });
  } else if (runtime) {
    watchScheduledRun(threadId, run, runtime, (settlement) => void finish(run.id, settlement));
  } else {
    // 已送达但没赶上看到本轮流（极短的一轮已经结束）：按成功结算。
    void finish(run.id, { outcome: RUN_OUTCOME.SUCCEEDED });
  }
  return outcome;
}

async function deliverOnce(threadId: string): Promise<DeliveryOutcome | null> {
  const run = await takeRun(threadId);
  if (!run) return null;
  // 认领返回前用户可能抢先开了一轮：留着已认领的运行，等这一轮结束再发。
  if (await threadOrHostBusy(threadId)) return DELIVERY_OUTCOME.BUSY;
  return sendRun(threadId, run);
}

const loop = createDeliveryLoop(LABEL, deliverOnce);

/** 去新对话的运行在循环外认领：认领时宿主建对话，之后挂到新对话名下投递。 */
async function claimNewThreadRun(run: ThreadScheduleRunDto): Promise<void> {
  claiming.add(run.id);
  try {
    const claimed = await claim(run);
    if (!claimed) return;
    if (!claimed.exec_thread_id) {
      markHandled(run);
      void finish(run.id, {
        outcome: RUN_OUTCOME.FAILED,
        errorCode: SCHEDULE_ERROR_CODE.RUN_INTERRUPTED,
      });
      return;
    }
    addClaimed(claimed.exec_thread_id, claimed);
    loop.ensure(claimed.exec_thread_id, true);
  } catch (error) {
    logger.warn(`${LABEL} claim failed run=${run.id}:`, error);
  } finally {
    claiming.delete(run.id);
  }
}

function queueRun(run: ThreadScheduleRunDto): void {
  if (handled.has(run.id) || claiming.has(run.id)) return;
  if ([...claimedByThread.values()].some((list) => list.some((item) => item.id === run.id))) return;
  queued(run.schedule_id, run.delayed);
  if (run.target === SCHEDULE_TARGET.NEW_THREAD) {
    void claimNewThreadRun(run);
    return;
  }
  const threadId = run.source_thread_id;
  const list = pendingByThread.get(threadId) ?? [];
  if (!list.some((item) => item.id === run.id)) pendingByThread.set(threadId, [...list, run]);
  loop.ensure(threadId, true);
}

let refreshing: Promise<void> | null = null;
let refreshAgain = false;

/** 拉一次本窗口可投的运行并排上；拉取中又被触发时，结束后再拉一次。 */
export function refreshPendingRuns(): Promise<void> {
  if (refreshing) {
    refreshAgain = true;
    return refreshing;
  }
  refreshing = (async () => {
    do {
      refreshAgain = false;
      try {
        for (const run of await fetchPendingRuns()) queueRun(run);
      } catch (error) {
        logger.warn(`${LABEL} pending failed:`, error);
      }
    } while (refreshAgain);
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** 订阅定时事件、启动时与窗口获得焦点时补拉。返回清理函数。 */
export function installScheduleDeliverer(): () => void {
  const offRun = listenHostEvent(EVENT.HOST.THREAD_SCHEDULE_RUN_CHANGED, (event) => {
    if (event.payload.status !== RUN_STATUS.QUEUED) return;
    queued(event.payload.schedule_id, event.payload.delayed);
    void refreshPendingRuns();
  });
  const offSchedule = listenHostEvent(EVENT.HOST.THREAD_SCHEDULE_CHANGED, (event) => {
    const threadId = event.payload.thread_id;
    if (threadId in useThreadScheduleStore.getState().byThread) void loadThreadSchedules(threadId);
  });
  const onFocus = () => void refreshPendingRuns();
  window.addEventListener("focus", onFocus);
  window.addEventListener("beforeunload", releaseClaimedRuns);
  const offIdle = onThreadsBecameIdle((threadIds) => {
    for (const threadId of threadIds) if (loop.isParked(threadId)) loop.ensure(threadId, true);
  });
  void refreshPendingRuns();
  return () => {
    offIdle();
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("beforeunload", releaseClaimedRuns);
    void offRun.then((unlisten) => unlisten());
    void offSchedule.then((unlisten) => unlisten());
  };
}

export function resetScheduleDelivererForTests(): void {
  loop.reset();
  for (const ids of [handled, claiming, settledRuns]) ids.clear();
  resetRunWatcherForTests();
  for (const timer of holdTimers.values()) clearTimeout(timer);
  holdTimers.clear();
  claimedByThread.clear();
  pendingByThread.clear();
  refreshing = null;
  refreshAgain = false;
  useThreadScheduleStore.getState().reset();
}
