/**
 * 任务投递：宿主把要发给执行 / 验收会话的话排进队列（`ISSUE_DELIVERY_CHANGED`）后，由应当投递的
 * 窗口认领，以**普通用户消息**发出（带宿主给的结构化前缀），用户段落盘后结算为已送达。
 *
 * - 这条路径只承载本人派发的内容：宿主在入队时断言来源是本人，前端不加 `systemOrigin`。
 * - 对话正忙时不认领，等它这一轮跑完（忙转闲会再唤起）再投，不插队。
 * - Host 上上一轮还在收尾（前端已空闲）时也不认领，等 `agent_thread_idle` 再来（兜底轮询）。
 * - 认领后发送撞上活动流（`SEND_REJECT_REASON.THREAD_STREAM_ACTIVE`）不算失败：不结算、持有同一认领，
 *   等空闲后用同一份内容重发（上一次已被拒、没有发出）。宿主的 `settle(false)` 没有软释放，一律计次退避，
 *   所以不能「先释放再重认领」。重发预算用尽才结算为失败；等待中循环被停掉（登出 / 卸载）就直接退出、
 *   不结算，交给租约到期回收。
 * - 认领只是租约：其他拒发或迟迟没落盘就结算为失败，宿主按退避表重排，满次数后标为「投递失败」。
 * - 宿主回 `retryAt`（还有在退避中的投递）时按时间再来一次。
 * - 同一对话只有一条串行循环；循环在跑时又来的触发记成 rearm，退出后再看一次。
 * - 任务新开对话时选了模型，认领带回 `threadModelKey`：对话还没跑过且本窗口可用时采用
 *   （同跨对话来信，见 `adoptThreadModel`），否则按窗口默认。
 */
import type { IssueDeliveryClaim } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { hostThreadBusy } from "../../stores/chatActions/streamActiveGuard";
import { threadIdleMark, waitForThreadIdle } from "../../stores/chatActions/threadIdleSignal";
import { useChatStore } from "../../stores/chatStore";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { threadBusy } from "../background-subagents/backgroundSubagentPoller";
import { isBusyRejection } from "../peer-inbox/deliveryLoop";
import { adoptThreadModel } from "../peer-inbox/threadModel";
import {
  ISSUE_BUSY_RETRY_MS,
  ISSUE_ERROR_RETRY_MS,
  ISSUE_MAX_CONSECUTIVE_ERRORS,
  ISSUE_MIN_RETRY_DELAY_MS,
  ISSUE_SAVE_TIMEOUT_MS,
  ISSUE_SETTLE_RETRIES,
  ISSUE_SETTLE_RETRY_MS,
  ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS,
  ISSUE_STREAM_ACTIVE_RETRY_MS,
} from "./constants";

const loops = new Map<string, Promise<void>>();
const rearm = new Set<string>();
const parked = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** 每次停掉投递（登出边界 / 卸载）加一；在途的循环比对它判断自己是否已被停掉。 */
let generation = 0;

/** 一次发送的结局：已落盘 / 撞上活动流（没发出，可持认领重发）/ 其他拒发或超时。 */
const ISSUE_SEND = { DELIVERED: "delivered", BUSY: "busy", FAILED: "failed" } as const;
type IssueSendOutcome = (typeof ISSUE_SEND)[keyof typeof ISSUE_SEND];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function settleClaim(claimId: string, delivered: boolean): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await invokeCmd(CMD.ISSUE_DELIVERY_SETTLE, { claimId, delivered });
      return;
    } catch (error) {
      const transient = CommandError.is(error) && error.retryable;
      if (!transient || attempt >= ISSUE_SETTLE_RETRIES) {
        logger.warn("issue delivery settle failed:", error);
        return;
      }
      await sleep(ISSUE_SETTLE_RETRY_MS);
    }
  }
}

/** 发出投递轮，用户段写入并落盘时为 `delivered`。只结算一次，超时后迟到的发送作废。 */
function sendIssueTurn(threadId: string, claim: IssueDeliveryClaim): Promise<IssueSendOutcome> {
  const models = useModelStore.getState();
  const modelKey = resolveThreadModelKey(models, threadId);
  const chat = useChatStore.getState();
  return new Promise((resolve) => {
    let settled = false;
    const settle = (outcome: IssueSendOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => settle(ISSUE_SEND.FAILED), ISSUE_SAVE_TIMEOUT_MS);
    chat.sendMessage({
      threadId,
      content: claim.content,
      modelKey,
      chatMode: chat.modeByThread[threadId] || "agent",
      enableThinking: resolveThreadThinking(models, threadId),
      reasoningEffort: resolveThreadEffort(models, threadId, modelKey) ?? undefined,
      onUserSegmentSaved: () => settle(ISSUE_SEND.DELIVERED),
      onRejected: (reason) =>
        settle(isBusyRejection({ kind: "rejected", reason }) ? ISSUE_SEND.BUSY : ISSUE_SEND.FAILED),
      isAbandoned: () => settled,
    });
  });
}

/**
 * 持有同一认领发送：撞上活动流就等空闲（或兜底间隔）后重发，最多等
 * `ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS` 次。返回是否送达；`null` 表示等待期间投递已被停掉，调用方不结算。
 */
async function sendHoldingClaim(
  threadId: string,
  claim: IssueDeliveryClaim,
  startedAt: number,
): Promise<boolean | null> {
  for (let waits = 0; ; waits += 1) {
    const idleMark = threadIdleMark(threadId);
    const outcome = await sendIssueTurn(threadId, claim);
    if (outcome !== ISSUE_SEND.BUSY) return outcome === ISSUE_SEND.DELIVERED;
    if (waits >= ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS) return false;
    await waitForThreadIdle(threadId, ISSUE_STREAM_ACTIVE_RETRY_MS, idleMark);
    if (generation !== startedAt) return null;
  }
}

async function threadKnown(threadId: string): Promise<boolean> {
  const has = () => useChatStore.getState().threads.some((thread) => thread.id === threadId);
  if (has()) return true;
  // 宿主可能刚为任务新开了对话，本窗口列表里还没有：重拉一次。
  await useChatStore.getState().refreshThreadList();
  return has();
}

function scheduleRetry(threadId: string, retryAt: number): void {
  if (timers.has(threadId)) return;
  const delay = Math.max(retryAt - Date.now(), ISSUE_MIN_RETRY_DELAY_MS);
  timers.set(
    threadId,
    setTimeout(() => {
      timers.delete(threadId);
      ensureIssueDelivery(threadId);
    }, delay),
  );
}

/** 投递一次；`null` 表示这会儿没有可投的，`true/false` 表示这次认领是否送达。 */
async function deliverOnce(threadId: string, startedAt: number): Promise<boolean | null> {
  const claim = await invokeCmd(CMD.ISSUE_DELIVERY_CLAIM, { threadId });
  if (!claim.claimId) {
    if (claim.retryAt !== null) scheduleRetry(threadId, claim.retryAt);
    return null;
  }
  adoptThreadModel(threadId, claim.threadModelKey);
  const delivered = threadBusy(threadId)
    ? false
    : await sendHoldingClaim(threadId, claim, startedAt);
  // 持认领等待时投递被停掉：不结算，认领由宿主租约到期回收。
  if (delivered === null) return null;
  await settleClaim(claim.claimId, delivered);
  return delivered;
}

async function runLoop(threadId: string): Promise<void> {
  const startedAt = generation;
  let errors = 0;
  for (;;) {
    if (generation !== startedAt) return;
    if (threadBusy(threadId)) {
      await waitForThreadIdle(threadId, ISSUE_BUSY_RETRY_MS);
      continue;
    }
    const idleMark = threadIdleMark(threadId);
    if (await hostThreadBusy(threadId)) {
      await waitForThreadIdle(threadId, ISSUE_STREAM_ACTIVE_RETRY_MS, idleMark);
      continue;
    }
    let outcome: boolean | null;
    try {
      if (!(await threadKnown(threadId))) return;
      outcome = await deliverOnce(threadId, startedAt);
    } catch (error) {
      logger.warn("issue delivery failed:", error);
      outcome = false;
    }
    if (outcome === null) return;
    if (outcome) {
      errors = 0;
      continue;
    }
    errors += 1;
    if (errors >= ISSUE_MAX_CONSECUTIVE_ERRORS) {
      parked.add(threadId);
      return;
    }
    await sleep(ISSUE_ERROR_RETRY_MS);
  }
}

/** 确保该对话有一条投递循环；`force` 解除因连续失败而停下的状态。 */
export function ensureIssueDelivery(threadId: string, force = false): void {
  if (!threadId) return;
  if (force) parked.delete(threadId);
  else if (parked.has(threadId)) return;
  if (loops.has(threadId)) {
    rearm.add(threadId);
    return;
  }
  const loop: Promise<void> = runLoop(threadId).finally(() => {
    // 停掉后又起了新循环时，旧循环退出不能把新循环的登记删掉。
    if (loops.get(threadId) !== loop) return;
    loops.delete(threadId);
    if (rearm.delete(threadId)) ensureIssueDelivery(threadId);
  });
  loops.set(threadId, loop);
}

async function deliverPending(): Promise<void> {
  try {
    const threadIds = await invokeCmd(CMD.ISSUE_DELIVERY_PENDING);
    for (const threadId of threadIds) ensureIssueDelivery(threadId, true);
  } catch (error) {
    logger.warn("issue delivery pending failed:", error);
  }
}

/** 订阅投递事件、启动时补投，并在对话忙转闲时补看一次。返回清理函数。 */
export function installIssueDeliverer(): () => void {
  const off = listenHostEvent(EVENT.HOST.ISSUE_DELIVERY_CHANGED, (event) => {
    ensureIssueDelivery(event.payload.thread_id);
  });
  void deliverPending();
  let previous = useChatStore.getState().streamingByThread;
  const unsubscribe = useChatStore.subscribe((state) => {
    const current = state.streamingByThread;
    if (current === previous) return;
    let becameIdle = false;
    for (const threadId of Object.keys(previous)) {
      if (previous[threadId] && !current[threadId]) {
        becameIdle = true;
        if (parked.has(threadId)) ensureIssueDelivery(threadId, true);
      }
    }
    previous = current;
    if (becameIdle) void deliverPending();
  });
  return () => {
    generation += 1;
    unsubscribe();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    void off.then((unlisten) => unlisten());
  };
}

/** 清掉本窗口的投递循环与定时器：登出边界与单测共用。在途的认领由宿主租约兜底过期。 */
export function resetIssueDeliverer(): void {
  generation += 1;
  loops.clear();
  rearm.clear();
  parked.clear();
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}
