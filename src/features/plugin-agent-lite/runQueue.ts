/**
 * 每条对话一条先进先出队列（契约 §3.1 规则 2）：同一对话正在跑就排队，前一轮结束后自动发出；
 * 不同对话互不等待、不设上限。只在内存里，应用重启即丢。
 *
 * 一条请求的结局：
 * - 立即受理（对话空闲、前面没人排队）：`enqueueRun` 在宿主受理后才 resolve `{queued:false}`，
 *   之后发 `started`；
 * - 排队（前面有人、前端或宿主判忙、发出后被宿主以「对话忙」拒）：`enqueueRun` 立即 resolve
 *   `{queued:true}` 并发 `queued`，轮到时受理发 `started`；
 * - 被拒（模型闸门、宿主报错、受理超时、账号已切换）：还没返回的 reject `PluginAgentLiteError`，
 *   已经以排队返回的发 `rejected` 事件。
 *
 * 受理后不等这一轮跑完：下一条照样先核前端 `streamingByThread` 与宿主活动流，忙就等宿主空闲
 * 事件（兜底按间隔重查）。发送链路一给出 stream id 就开始观察这条流（`runObservation`），受理后
 * 由 `runEndWatch` 在流结束时发终态。
 */
import {
  PLUGIN_AGENT_LITE_ERROR_KIND,
  PLUGIN_AGENT_LITE_IDLE_FALLBACK_MS,
  PLUGIN_AGENT_LITE_REJECT_REASON,
  PLUGIN_AGENT_LITE_RUN_PHASE,
} from "./constants";
import { errorEventFields, PluginAgentLiteError } from "./errors";
import { liteHost } from "./liteHost";
import {
  finishRun,
  getRun,
  PLUGIN_AGENT_LITE_RUN_STATUS,
  resetRunRegistry,
  updateRun,
} from "./runRegistry";
import { resetRunEndWatchers, watchRunEnd } from "./runEndWatch";
import { emitPluginAgentLiteRunEvent, resetPluginAgentLiteRunEvents } from "./runEvents";
import {
  dropRunObservation,
  emitRunTerminal,
  markRunAccepted,
  observeRunStream,
  resetRunObservations,
} from "./runObservation";
import { dispatchTurn, type DispatchedTurn, type TurnDispatchOutcome } from "./turnDispatch";

const STATUS = PLUGIN_AGENT_LITE_RUN_STATUS;
const PHASE = PLUGIN_AGENT_LITE_RUN_PHASE;

type Accepted = Extract<TurnDispatchOutcome, { accepted: true }>;
type NotAccepted = Extract<TurnDispatchOutcome, { accepted: false }>;

/** 还没给调用方的结果：resolve 的值是契约返回里的 `queued`。 */
interface PendingResult {
  resolve: (queued: boolean) => void;
  reject: (error: PluginAgentLiteError) => void;
}

export interface QueueEntry {
  runId: string;
  threadId: string;
  instanceId: string;
  turn: DispatchedTurn;
  /** 账号作用域代次：切了账号的请求不再发出。 */
  generation: number;
}

interface QueueItem extends QueueEntry {
  /** 还没给调用方结果时在这里；给过（受理或排队）就清掉。 */
  pending: PendingResult | null;
}

const queues = new Map<string, QueueItem[]>();
const pumping = new Set<string>();
let epoch = 0;

function emit(item: QueueEntry, phase: typeof PHASE.QUEUED | typeof PHASE.STARTED): void {
  emitPluginAgentLiteRunEvent(item.instanceId, {
    runId: item.runId,
    threadId: item.threadId,
    phase,
  });
}

function markQueued(item: QueueItem): void {
  if (!item.pending) return;
  item.pending.resolve(true);
  item.pending = null;
  emit(item, PHASE.QUEUED);
}

function rejectItem(item: QueueItem, error: PluginAgentLiteError): void {
  dropRunObservation(item.runId);
  finishRun(item.runId);
  if (item.pending) {
    item.pending.reject(error);
    item.pending = null;
    return;
  }
  emitRunTerminal(item.runId, {
    runId: item.runId,
    threadId: item.threadId,
    phase: PHASE.REJECTED,
    ...errorEventFields(error),
  });
}

function frontBusy(threadId: string): boolean {
  const chat = liteHost.chat();
  return Boolean(chat.streamingByThread[threadId] || chat.modeTransitioningByThread?.[threadId]);
}

/** 前端忙：等 store 变成不忙，最多等一个兜底间隔（之后外层循环重查）。 */
function waitFrontIdle(threadId: string): Promise<void> {
  return new Promise((resolve) => {
    let off: () => void = () => undefined;
    const done = () => {
      clearTimeout(timer);
      off();
      resolve();
    };
    const timer = setTimeout(done, PLUGIN_AGENT_LITE_IDLE_FALLBACK_MS);
    off = liteHost.subscribeChat(() => {
      if (!frontBusy(threadId)) done();
    });
  });
}

function onAccepted(item: QueueItem, outcome: Accepted): void {
  updateRun(item.runId, { status: STATUS.RUNNING, streamId: outcome.streamId });
  if (item.pending) {
    item.pending.resolve(false);
    item.pending = null;
  }
  if (getRun(item.runId)?.stopRequested) {
    // 受理前插件已要求停止：`stopRun` 已回 `stopped:true` 并发了 stopped 事件。
    dropRunObservation(item.runId);
    liteHost.chat().stopStreaming(item.threadId);
    finishRun(item.runId);
    return;
  }
  emit(item, PHASE.STARTED);
  markRunAccepted(item.runId);
  watchRunEnd(item.runId, item.threadId, outcome.streamId);
}

function rejectedError(outcome: NotAccepted): PluginAgentLiteError {
  return new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.REJECTED, {
    reason: outcome.reason,
    ...(outcome.hostErrorCode ? { hostErrorCode: outcome.hostErrorCode } : {}),
  });
}

/** 处理队头一条；返回后由 {@link pump} 继续看下一条。 */
async function step(threadId: string, item: QueueItem, queue: QueueItem[]): Promise<void> {
  // 判忙 / 发送期间可能已被 `cancelQueuedRun` 移出队列：找不到就不动（splice(-1) 会删错）。
  const drop = () => {
    const index = queue.indexOf(item);
    if (index >= 0) queue.splice(index, 1);
  };
  if (!liteHost.isCurrentGeneration(item.generation)) {
    drop();
    rejectItem(
      item,
      new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.UNAVAILABLE, {
        reason: PLUGIN_AGENT_LITE_REJECT_REASON.ACCOUNT_SWITCHED,
      }),
    );
    return;
  }
  const mark = liteHost.threadIdleMark(threadId);
  if (frontBusy(threadId)) {
    markQueued(item);
    await waitFrontIdle(threadId);
    return;
  }
  if (await liteHost.hostThreadBusy(threadId)) {
    markQueued(item);
    await liteHost.waitForThreadIdle(threadId, PLUGIN_AGENT_LITE_IDLE_FALLBACK_MS, mark);
    return;
  }
  if (getRun(item.runId)?.status !== STATUS.QUEUED) return; // 判忙期间被停掉了
  updateRun(item.runId, { status: STATUS.SENDING });
  const outcome = await dispatchTurn(threadId, item.turn, (streamId) =>
    observeRunStream(item.runId, streamId),
  );
  if (!getRun(item.runId)) return; // 等受理期间运行态已整体重置（登出 / 切账号）
  if (outcome.accepted) {
    drop();
    onAccepted(item, outcome);
    return;
  }
  dropRunObservation(item.runId);
  if (outcome.busy && !getRun(item.runId)?.stopRequested) {
    updateRun(item.runId, { status: STATUS.QUEUED });
    markQueued(item);
    await liteHost.waitForThreadIdle(threadId, PLUGIN_AGENT_LITE_IDLE_FALLBACK_MS, mark);
    return;
  }
  drop();
  if (getRun(item.runId)?.stopRequested) finishRun(item.runId);
  else rejectItem(item, rejectedError(outcome));
}

async function pump(threadId: string): Promise<void> {
  if (pumping.has(threadId)) return;
  pumping.add(threadId);
  const startedEpoch = epoch;
  try {
    for (;;) {
      const queue = queues.get(threadId);
      const item = queue?.[0];
      if (!queue || !item || startedEpoch !== epoch) break;
      const run = getRun(item.runId);
      if (!run || run.status === STATUS.ENDED) {
        queue.shift();
        continue;
      }
      await step(threadId, item, queue);
    }
  } finally {
    if (queues.get(threadId)?.length === 0) queues.delete(threadId);
    if (startedEpoch === epoch) pumping.delete(threadId);
  }
}

/**
 * 排进 `threadId` 的队列。resolve 的值是契约返回里的 `queued`；被拒时 reject `PluginAgentLiteError`。
 * 调用前 run 必须已登记（状态 queued）。
 */
export function enqueueRun(entry: QueueEntry): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const queue = queues.get(entry.threadId) ?? [];
    queues.set(entry.threadId, queue);
    const item: QueueItem = { ...entry, pending: { resolve, reject } };
    queue.push(item);
    if (queue.length > 1) markQueued(item);
    void pump(entry.threadId);
  });
}

/** 从队列里取消一条（停止排队中的那一轮）；不在队列里返回 false。 */
export function cancelQueuedRun(threadId: string, runId: string): boolean {
  const queue = queues.get(threadId);
  const index = queue?.findIndex((item) => item.runId === runId) ?? -1;
  if (!queue || index < 0) return false;
  const [item] = queue.splice(index, 1);
  finishRun(runId);
  // 排队中的请求都已经以 queued 返回过；万一还没有（判忙途中被停），给调用方一个排队结果。
  if (item?.pending) {
    item.pending.resolve(true);
    item.pending = null;
  }
  return true;
}

/** 这条对话上排队中的运行 id，按排队先后。 */
export function queuedRunIds(threadId: string): string[] {
  return (queues.get(threadId) ?? []).map((item) => item.runId);
}

/** 登出 / 切账号 / 单测：清空队列、登记表与未派发事件；还没给结果的请求报 UNAVAILABLE。 */
export function resetPluginAgentLiteRuntime(): void {
  epoch += 1;
  const unavailable = new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.UNAVAILABLE, {
    reason: PLUGIN_AGENT_LITE_REJECT_REASON.ACCOUNT_SWITCHED,
  });
  for (const queue of queues.values()) {
    for (const item of queue) item.pending?.reject(unavailable);
  }
  queues.clear();
  pumping.clear();
  resetRunEndWatchers();
  resetRunObservations();
  resetRunRegistry();
  resetPluginAgentLiteRunEvents();
}
