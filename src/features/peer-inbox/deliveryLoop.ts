/**
 * 认领式投递的公共骨架：每条对话一条串行循环、忙时等、连续失败停下（parked），以及
 * 「发一轮系统消息、Host 登记了这一轮流才算送达」的发送助手。来信（peer）与问题表回答共用。
 *
 * - 忙的判定以前端（在答 / 切模式）与 Host 活动流表两者为准：前端已空闲、Host 上一轮还在收尾时
 *   也不认领；认领后才发现忙（或发送撞上 `THREAD_STREAM_ACTIVE`）就软释放，不计失败。Host 仍忙时等
 *   `agent_thread_idle`（`waitForThreadIdle`），收到就立即重投，按 `PEER_STREAM_ACTIVE_RETRY_MS` 兜底。
 *   系统轮撞上模型目录未就绪（`MODEL_CATALOG_PENDING`，启动期凭据还没装好）同样按忙处理，不 parked。
 * - 送达只认 `onUserSegmentSaved`（Host 登记本轮流后回调，带本轮用户段 id）与 Host 命令的返回值，
 *   不在流注销 / 忙转闲的瞬间读会话记录推断是否送达。
 */
import {
  SEND_REJECT_REASON,
  type SendMessageOptions,
  type SendRejectReason,
} from "../../entities/chat/segmentTypes";
import type { UnattendedTurn } from "../../entities/chat/coreTypes";
import { CommandError } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { hostStreamRunning, hostThreadBusy } from "../../stores/chatActions/streamActiveGuard";
import { threadIdleMark, waitForThreadIdle } from "../../stores/chatActions/threadIdleSignal";
import { useChatStore } from "../../stores/chatStore";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { threadBusy } from "../background-subagents/backgroundSubagentPoller";
import {
  PEER_BUSY_RETRY_MS,
  PEER_ERROR_RETRY_MS,
  PEER_MAX_CONSECUTIVE_ERRORS,
  PEER_SAVE_TIMEOUT_MS,
  PEER_SETTLE_RETRIES,
  PEER_SETTLE_RETRY_MS,
  PEER_STREAM_ACTIVE_RETRY_MS,
} from "./constants";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 结算类调用：只对瞬时错误（`retryable`）按预算重试，其余记日志后放弃（等租约过期）。 */
export async function settleWithRetry(label: string, call: () => Promise<unknown>): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await call();
      return;
    } catch (error) {
      const transient = CommandError.is(error) && error.retryable;
      if (!transient || attempt >= PEER_SETTLE_RETRIES) {
        logger.warn(`${label} settle failed:`, error);
        return;
      }
      await sleep(PEER_SETTLE_RETRY_MS);
    }
  }
}

/** 前端在答 / 切模式，或 Host 上该对话仍登记着活动流（上一轮还在收尾）。 */
export async function threadOrHostBusy(threadId: string): Promise<boolean> {
  return threadBusy(threadId) || (await hostThreadBusy(threadId));
}

/** 系统轮可带的字段；无人值守三项（`UnattendedTurn`）只给定时轮用。 */
export type SystemTurnFields = Pick<
  SendMessageOptions,
  "content" | "displayContent" | "peerMessages" | "questionAnswers" | "systemOrigin"
> &
  UnattendedTurn;

/**
 * 系统轮的发送结果：Host 已登记（带本轮用户段 id）/ 被拒（带拒发原因与宿主错误码）/ 迟迟没登记（超时）/
 * 确认超时但 Host 活动流表里本轮流仍在跑（已发出，只是确认没赶上，按已送达结算）。
 */
export type SystemTurnResult =
  | { kind: "saved"; segmentId: string }
  | { kind: "running" }
  | { kind: "rejected"; reason?: SendRejectReason; errorCode?: string }
  | { kind: "timeout" };

/** 发送前就判定为忙（未发出）时的结果，与发送撞上活动流的拒绝同等对待。 */
export const SYSTEM_TURN_BUSY: SystemTurnResult = {
  kind: "rejected",
  reason: SEND_REJECT_REASON.THREAD_STREAM_ACTIVE,
};

/** 按「忙」处理的拒发原因：对话仍有活动流，或模型目录还没就绪（启动期的瞬时状态）。 */
const BUSY_REJECT_REASONS: ReadonlySet<SendRejectReason> = new Set([
  SEND_REJECT_REASON.THREAD_STREAM_ACTIVE,
  SEND_REJECT_REASON.MODEL_CATALOG_PENDING,
]);

/** 是否属于软拒绝（对话仍有活动流 / 模型目录未就绪）：退避重投、不计失败。 */
export function isBusyRejection(result: SystemTurnResult): boolean {
  return (
    result.kind === "rejected" &&
    result.reason !== undefined &&
    BUSY_REJECT_REASONS.has(result.reason)
  );
}

/**
 * 发出一轮系统消息，等 Host 登记这一轮流。只结算一次：超时后认领已释放、内容会被重新认领，
 * 迟到的发送必须作废，否则同一份内容会投两次。
 *
 * 超时时先问 Host 本轮流（发送后该对话首个写入的 `streamId`）是否还在跑：在跑就是已发出、
 * 只是确认没赶上（`running`），免得释放 / 租约到期后同一份内容再投一遍；不在跑才算超时。
 */
export function sendSystemTurn(
  threadId: string,
  fields: SystemTurnFields,
): Promise<SystemTurnResult> {
  const models = useModelStore.getState();
  const modelKey = resolveThreadModelKey(models, threadId);
  const chat = useChatStore.getState();
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    // 投递前对话是空闲的：发送后第一条写进 `streamingByThread` 的就是本轮。
    let streamId: string | undefined;
    const stopWatching = useChatStore.subscribe((state) => {
      streamId ??= state.streamingByThread[threadId]?.streamId || undefined;
    });
    const settle = (result: SystemTurnResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopWatching();
      resolve(result);
    };
    const settleTimedOut = async () => {
      timedOut = true;
      const running = streamId ? await hostStreamRunning(streamId) : false;
      settle(running ? { kind: "running" } : { kind: "timeout" });
    };
    const timer = setTimeout(() => void settleTimedOut(), PEER_SAVE_TIMEOUT_MS);
    chat.sendMessage({
      ...fields,
      threadId,
      modelKey,
      chatMode: chat.modeByThread[threadId] || "agent",
      enableThinking: resolveThreadThinking(models, threadId),
      reasoningEffort: resolveThreadEffort(models, threadId, modelKey) ?? undefined,
      onUserSegmentSaved: (segmentId) => settle({ kind: "saved", segmentId }),
      onRejected: (reason, errorCode) => settle({ kind: "rejected", reason, errorCode }),
      isAbandoned: () => settled || timedOut,
    });
  });
}

async function threadKnown(threadId: string): Promise<boolean> {
  const has = () => useChatStore.getState().threads.some((thread) => thread.id === threadId);
  if (has()) return true;
  // 内容可能投给本窗口还没列出的对话（刚由别处创建）：重拉一次列表。
  await useChatStore.getState().refreshThreadList();
  return has();
}

/** 一次投递的结果：`busy` 表示对话仍有活动流（软释放），退避后重投、不计失败。 */
export const DELIVERY_OUTCOME = {
  DELIVERED: "delivered",
  REJECTED: "rejected",
  BUSY: "busy",
} as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOME)[keyof typeof DELIVERY_OUTCOME];

/** 系统轮发送结果 → 循环结果（超时与其他拒发都算失败）。 */
export function outcomeOf(result: SystemTurnResult): DeliveryOutcome {
  if (result.kind === "saved" || result.kind === "running") return DELIVERY_OUTCOME.DELIVERED;
  return isBusyRejection(result) ? DELIVERY_OUTCOME.BUSY : DELIVERY_OUTCOME.REJECTED;
}

/** 投递一次；`null` 表示没有可投的内容，否则是这次认领的结果。 */
export type DeliverOnce = (threadId: string) => Promise<DeliveryOutcome | null>;

export interface DeliveryLoop {
  /** 确保该对话有一条循环；已在跑时记一次 rearm。`force` 会解除因连续失败而停下的状态。 */
  ensure: (threadId: string, force?: boolean) => void;
  isParked: (threadId: string) => boolean;
  reset: () => void;
}

export function createDeliveryLoop(label: string, deliverOnce: DeliverOnce): DeliveryLoop {
  const loops = new Map<string, Promise<void>>();
  const rearm = new Set<string>();
  const parked = new Set<string>();

  async function runLoop(threadId: string): Promise<void> {
    let errors = 0;
    for (;;) {
      if (threadBusy(threadId)) {
        await sleep(PEER_BUSY_RETRY_MS);
        continue;
      }
      // 先记水位再判忙 / 投递：空闲事件若赶在开始等待之前到，等待立即返回。
      const idleMark = threadIdleMark(threadId);
      if (await hostThreadBusy(threadId)) {
        await waitForThreadIdle(threadId, PEER_STREAM_ACTIVE_RETRY_MS, idleMark);
        continue;
      }
      let outcome: DeliveryOutcome | null;
      try {
        if (!(await threadKnown(threadId))) return;
        outcome = await deliverOnce(threadId);
      } catch (error) {
        logger.warn(`${label} delivery failed:`, error);
        outcome = DELIVERY_OUTCOME.REJECTED;
      }
      if (outcome === null) return;
      if (outcome === DELIVERY_OUTCOME.DELIVERED) {
        errors = 0;
        continue;
      }
      if (outcome === DELIVERY_OUTCOME.BUSY) {
        await waitForThreadIdle(threadId, PEER_STREAM_ACTIVE_RETRY_MS, idleMark);
        continue;
      }
      errors += 1;
      if (errors >= PEER_MAX_CONSECUTIVE_ERRORS) {
        parked.add(threadId);
        return;
      }
      await sleep(PEER_ERROR_RETRY_MS);
    }
  }

  function ensure(threadId: string, force = false): void {
    if (!threadId) return;
    if (force) parked.delete(threadId);
    else if (parked.has(threadId)) return;
    if (loops.has(threadId)) {
      rearm.add(threadId);
      return;
    }
    const loop = runLoop(threadId).finally(() => {
      loops.delete(threadId);
      if (rearm.delete(threadId)) ensure(threadId);
    });
    loops.set(threadId, loop);
  }

  return {
    ensure,
    isParked: (threadId) => parked.has(threadId),
    reset: () => {
      loops.clear();
      rearm.clear();
      parked.clear();
    },
  };
}
