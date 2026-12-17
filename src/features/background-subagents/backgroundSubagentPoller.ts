/**
 * 后台子代理轮询：某个对话的一轮结束后开始长轮询 sidecar，直到它名下没有在跑、也没有待送达的
 * 子代理为止。
 *
 * - 事件整批交给 `applyBackgroundEvents` 接回原来的卡片（子线程帧合成一次 store 写入）；
 * - 有做完的结论、且对话空闲（没有在答、没在切模式）时认领并唤醒新的一轮，同时做完的几个
 *   合成一轮。对话正忙时等它这一轮跑完再看——忙着的那一轮会在下一步前自己收走。
 * - 唤醒轮是系统消息（`systemOrigin`），不算用户发言。认领只是租约：Host 登记了这一轮流后才结算为
 *   已送达；认领返回时对话又忙起来、发送被拒、或迟迟没发出去，就释放认领，结论留给下一次，不会丢。
 *   唤醒前与认领后都以 Host 的活动流表判忙（前端已空闲时 Host 可能还在收尾上一轮）。
 * - 轮后完成的后台压缩（`compactions`）不唤醒新一轮：对话空闲时按 kind 认领、校验后写摘要段
 *   （`postTurnCompaction`）。它不进提示条的后台任务名单，由「正在后台整理上下文」一行展示。
 */
import { CMD } from "../../platform/commands";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { WORKER_KIND } from "../../generated/ipc_constants";
import { useChatStore } from "../../stores/chatStore";
import { SEND_REJECT_REASON } from "../../entities/chat/segmentTypes";
import { hostThreadBusy } from "../../stores/chatActions/streamActiveGuard";
import { threadIdleMark, waitForThreadIdle } from "../../stores/chatActions/threadIdleSignal";
import { useBackgroundCompactStore } from "../background-compact/backgroundCompactStore";
import { deliverCompactions } from "../background-compact/postTurnCompaction";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { applyBackgroundEvents } from "./backgroundSubagentEvents";
import {
  useBackgroundSubagentStore,
  type BackgroundWorkerSummary,
} from "./backgroundSubagentStore";
import { SYSTEM_ORIGIN_SUBAGENT_RESULTS } from "./subagentWakeText";
import { setTerminalBackgroundStartListener } from "./terminalBackground";
import { flushTurnCompletion, setTurnCompletionIdleWatcher } from "./turnCompletionNotice";

export const BACKGROUND_POLL_WAIT_MS = 20_000;
/** 每个轮询的第一次不长等：否则提示条要等整整一个长轮询才拿到在跑名单（后台终端只能从这里来）。 */
export const BACKGROUND_FIRST_POLL_WAIT_MS = 0;
export const BACKGROUND_BUSY_RETRY_MS = 1_500;
export const BACKGROUND_ERROR_RETRY_MS = 3_000;
/**
 * Host 上该对话仍有活动流（含唤醒撞上 `AGENT_THREAD_STREAM_ACTIVE`）时的兜底间隔：收到
 * `agent_thread_idle` 立即重投，这里只是事件丢了时的轮询。不计入连续失败、不限次数。
 */
export const BACKGROUND_STREAM_ACTIVE_RETRY_MS = 3_000;
/** 等唤醒轮用户段落盘的上限；须短于 sidecar 的认领租约（120s），释放才赶在租约自动过期之前。 */
export const BACKGROUND_WAKE_SAVE_TIMEOUT_MS = 90_000;
/** 结算遇到瞬时错误（`retryable`）时的重试次数与间隔；仍失败就等租约过期，结论可能再送一次（至少一次）。 */
export const BACKGROUND_SETTLE_RETRIES = 1;
export const BACKGROUND_SETTLE_RETRY_MS = 1_000;
const MAX_CONSECUTIVE_ERRORS = 5;

interface PollSnapshot {
  events: Record<string, unknown>[];
  cursor: number;
  running: BackgroundWorkerSummary[];
  undelivered: number;
  /** 做完、待前端认领的轮后压缩结果数（不计入 `undelivered`）。 */
  compactions?: number;
}

interface ClaimResult {
  claim_id: string;
  results: unknown[];
  content: string;
}

const loops = new Map<string, Promise<void>>();
const cursors = new Map<string, number>();
/** 轮询在跑时又被要求轮询的对话：它可能正拿着「没有在跑」的快照准备退出，退出后再看一次。 */
const rearm = new Set<string>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function threadBusy(threadId: string): boolean {
  const chat = useChatStore.getState();
  return Boolean(chat.streamingByThread[threadId] || chat.modeTransitioningByThread?.[threadId]);
}

/** 一次唤醒的结果：`busy` 表示 Host 上该对话仍有活动流，退避后重投。 */
type WakeOutcome = "delivered" | "rejected" | "busy";

async function wake(threadId: string): Promise<WakeOutcome | null> {
  const claim = (await invokeCmd(CMD.AGENT_WORKERS_CLAIM, {
    threadId,
  })) as unknown as ClaimResult | null;
  if (!claim?.claim_id || !claim.content) return null;
  // 认领返回前排队消息或用户可能抢先开了一轮，或 Host 还在收尾上一轮：此时发会被拒，直接释放。
  const outcome: WakeOutcome =
    threadBusy(threadId) || (await hostThreadBusy(threadId))
      ? "busy"
      : await sendWake(threadId, claim.content);
  await settleClaim(threadId, claim.claim_id, outcome === "delivered");
  return outcome;
}

/**
 * 结算认领。送达语义是「至少一次」：结算没到 Host 时租约到期自动释放，已送达的结论会被下一次
 * 唤醒再认领一遍。瞬时错误短重试一次把这种重发压到极少；确定性错误重试也一样失败，不重试。
 */
async function settleClaim(
  threadId: string,
  claimId: string,
  delivered: boolean,
  discard = false,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await invokeCmd(CMD.AGENT_WORKERS_SETTLE, {
        threadId,
        claimId,
        delivered,
        ...(discard ? { discard } : {}),
      });
      return;
    } catch (error) {
      const transient = CommandError.is(error) && error.retryable;
      if (!transient || attempt >= BACKGROUND_SETTLE_RETRIES) {
        logger.warn("background subagent settle failed:", error);
        return;
      }
      await sleep(BACKGROUND_SETTLE_RETRY_MS);
    }
  }
}

/**
 * 发出唤醒轮，Host 登记了这一轮流时返回 `delivered`；撞上 Host 仍有活动流返回 `busy`，
 * 其余被拒或迟迟没发出去返回 `rejected`。
 * 只结算一次：超时后认领已释放、结论会被下一次唤醒重新认领，所以这次发送必须作废，
 * 迟到的发送（如水合超过超时）不再发出，否则同一份结论会送达两次。
 */
function sendWake(threadId: string, content: string): Promise<WakeOutcome> {
  const models = useModelStore.getState();
  const modelKey = resolveThreadModelKey(models, threadId);
  const chat = useChatStore.getState();
  return new Promise((resolve) => {
    let settled = false;
    const settle = (outcome: WakeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => settle("rejected"), BACKGROUND_WAKE_SAVE_TIMEOUT_MS);
    chat.sendMessage({
      threadId,
      content,
      modelKey,
      chatMode: chat.modeByThread[threadId] || "agent",
      enableThinking: resolveThreadThinking(models, threadId),
      reasoningEffort: resolveThreadEffort(models, threadId, modelKey) ?? undefined,
      systemOrigin: SYSTEM_ORIGIN_SUBAGENT_RESULTS,
      onUserSegmentSaved: () => settle("delivered"),
      onRejected: (reason) =>
        settle(reason === SEND_REJECT_REASON.THREAD_STREAM_ACTIVE ? "busy" : "rejected"),
      isAbandoned: () => settled,
    });
  });
}

const isCompaction = (job: BackgroundWorkerSummary) => job.kind === WORKER_KIND.COMPACTION;

function claimCompactions(threadId: string): Promise<boolean> {
  return deliverCompactions(threadId, {
    busy: threadBusy,
    settle: (claimId, delivered, discard) => settleClaim(threadId, claimId, delivered, discard),
  });
}

async function runLoop(threadId: string): Promise<void> {
  const store = useBackgroundSubagentStore.getState();
  let errors = 0;
  let first = true;
  for (;;) {
    const cursor = cursors.get(threadId) ?? 0;
    let snapshot: PollSnapshot;
    // 发请求时已空闲：流已收尾，sidecar 该移交的压缩都已登记，快照里没有就是不会再来。
    const idleBeforePoll = !threadBusy(threadId);
    try {
      snapshot = (await invokeCmd(CMD.AGENT_WORKERS_POLL, {
        threadId,
        cursor,
        waitMs: first ? BACKGROUND_FIRST_POLL_WAIT_MS : BACKGROUND_POLL_WAIT_MS,
      })) as unknown as PollSnapshot;
      errors = 0;
      first = false;
    } catch (error) {
      errors += 1;
      logger.warn("background subagent poll failed:", error);
      if (errors >= MAX_CONSECUTIVE_ERRORS) break;
      await sleep(BACKGROUND_ERROR_RETRY_MS);
      continue;
    }
    // sidecar 重启或登记被清理后序号从头计：游标回到 0 再读一次，别漏掉新事件。
    if (snapshot.cursor < cursor) {
      cursors.set(threadId, 0);
      continue;
    }
    applyBackgroundEvents(threadId, snapshot.events);
    cursors.set(threadId, snapshot.cursor);
    const compactionRunning = snapshot.running.some(isCompaction);
    const compactions = snapshot.compactions ?? 0;
    store.setThread(threadId, {
      running: snapshot.running.filter((job) => !isCompaction(job)),
      undelivered: snapshot.undelivered,
    });
    if (compactions > 0) {
      if (threadBusy(threadId)) {
        await sleep(BACKGROUND_BUSY_RETRY_MS);
        continue;
      }
      try {
        if (!(await claimCompactions(threadId))) await sleep(BACKGROUND_BUSY_RETRY_MS);
      } catch (error) {
        logger.warn("post-turn compaction delivery failed:", error);
        await sleep(BACKGROUND_ERROR_RETRY_MS);
      }
      continue;
    }
    if (idleBeforePoll && !threadBusy(threadId) && !compactionRunning) {
      // 任务已作废（流断开没收到 compact_discarded、轮后摘要失败）：暂存与提示条不再留。
      useBackgroundCompactStore.getState().clear(threadId);
    }
    if (snapshot.undelivered > 0) {
      if (threadBusy(threadId)) {
        await sleep(BACKGROUND_BUSY_RETRY_MS);
        continue;
      }
      const idleMark = threadIdleMark(threadId);
      if (await hostThreadBusy(threadId)) {
        await waitForThreadIdle(threadId, BACKGROUND_STREAM_ACTIVE_RETRY_MS, idleMark);
        continue;
      }
      try {
        if ((await wake(threadId)) === "busy") {
          await waitForThreadIdle(threadId, BACKGROUND_STREAM_ACTIVE_RETRY_MS, idleMark);
        }
      } catch (error) {
        logger.warn("background subagent wake failed:", error);
        await sleep(BACKGROUND_ERROR_RETRY_MS);
      }
      continue;
    }
    if (snapshot.running.length === 0) break;
  }
  store.clearThread(threadId);
  // 后台已空：挂着的完成通知可以发了。若刚发出的唤醒轮（或排队消息）正在答，留给它结束时再发。
  if (!threadBusy(threadId)) flushTurnCompletion(threadId);
}

/** 确保该对话有一个轮询在跑；已在跑时什么都不做。 */
export function ensureBackgroundPolling(threadId: string): void {
  if (!threadId) return;
  if (loops.has(threadId)) {
    rearm.add(threadId);
    return;
  }
  const loop = runLoop(threadId).finally(() => {
    loops.delete(threadId);
    if (rearm.delete(threadId)) ensureBackgroundPolling(threadId);
  });
  loops.set(threadId, loop);
}

/** 任意对话的一轮结束时都看一眼：这一轮可能派了后台子代理。 */
export function installBackgroundSubagentPoller(): () => void {
  let previous = useChatStore.getState().streamingByThread;
  const activeThreadId = useChatStore.getState().activeThreadId;
  if (activeThreadId) ensureBackgroundPolling(activeThreadId);
  // 终端后台等待常在这一轮还在跑时就开始：立刻轮询，提示条才能马上出现。
  setTerminalBackgroundStartListener(ensureBackgroundPolling);
  setTurnCompletionIdleWatcher(ensureBackgroundPolling);
  const unsubscribe = useChatStore.subscribe((state) => {
    const current = state.streamingByThread;
    if (current === previous) return;
    for (const threadId of Object.keys(previous)) {
      if (previous[threadId] && !current[threadId]) ensureBackgroundPolling(threadId);
    }
    previous = current;
  });
  return () => {
    setTerminalBackgroundStartListener(null);
    setTurnCompletionIdleWatcher(null);
    unsubscribe();
  };
}

export function resetBackgroundPollingForTests(): void {
  loops.clear();
  cursors.clear();
  rearm.clear();
}
