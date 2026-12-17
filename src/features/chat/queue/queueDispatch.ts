/**
 * 预发送队列的出队发送：先以 Host 的活动流表判忙，再取出、发送。
 *
 * 队列在「流式 → 空闲」那一跳出队，而这正是 Host 还在收尾上一轮（流槽未释放）的窗口；只看前端
 * 状态就发，会被 `AGENT_THREAD_STREAM_ACTIVE` 拒掉。这里：
 * - 发之前 Host 仍忙：等 Host 的 `agent_thread_idle`（兜底按间隔轮询），超过次数就暂停队列，留给用户手动发；
 * - 发出后撞上活动流：消息放回原位，同样等空闲后重投（只发一次：上一次已被 Host 拒绝、本地已撤回）；
 * - 其他原因被拒：放回原位并暂停，不丢消息。
 */
import type { SendMessageOptions } from "../../../entities/chat/segmentTypes";
import { SEND_REJECT_REASON } from "../../../entities/chat/segmentTypes";
import { logger } from "../../../platform/log";
import { hostThreadBusy } from "../../../stores/chatActions/streamActiveGuard";
import { threadIdleMark, waitForThreadIdle } from "../../../stores/chatActions/threadIdleSignal";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore, type QueuedMessage } from "../../../stores/queuedMessageStore";
import { withPluginBindings } from "../../plugin-workspace/agentBindings";

/**
 * Host 仍有活动流时的兜底间隔：收到 `agent_thread_idle` 会立即重投，这里只是事件丢了时的轮询。
 */
export const QUEUE_STREAM_ACTIVE_RETRY_MS = 3_000;
/**
 * Host 一直忙时最多等几次；用尽就暂停队列，交给用户。总窗口 3s×4=12s，不短于原来的 1s×10。
 */
export const QUEUE_STREAM_ACTIVE_MAX_ATTEMPTS = 4;

export interface QueueDispatchRequest {
  threadId: string;
  /** 指定发哪一条；缺省队首。 */
  itemId?: string;
  sendMessage: (options: SendMessageOptions) => void;
  /** 发之前的本地闸门（禁用、暂停、前端仍在流式等），每次重试都会重新判。 */
  canSend: () => boolean;
}

/** 同一对话同时只跑一条出队流程，避免两条先后出队、后一条被「已有在途流」拒掉。 */
const inFlight = new Set<string>();

/** 前端视角的空闲：没有在途流、不在切模式。 */
export function threadIdle(threadId: string): boolean {
  const chat = useChatStore.getState();
  return !chat.streamingByThread[threadId] && !chat.modeTransitioningByThread?.[threadId];
}

function pauseQueue(threadId: string, why: string): void {
  logger.warn(`[queue] ${why}，暂停队列 thread=${threadId}`);
  useQueuedMessageStore.getState().setPaused(threadId, true);
}

function sendTaken(
  request: QueueDispatchRequest,
  item: QueuedMessage,
  index: number,
  attempt: number,
): void {
  const { threadId } = request;
  const original = item.options;
  const idleMark = threadIdleMark(threadId);
  request.sendMessage(
    withPluginBindings({
      ...original,
      onRejected: (reason) => {
        useQueuedMessageStore.getState().restore(threadId, item, index);
        if (reason !== SEND_REJECT_REASON.THREAD_STREAM_ACTIVE) {
          pauseQueue(threadId, "排队消息发送被拒");
          return;
        }
        void waitForThreadIdle(threadId, QUEUE_STREAM_ACTIVE_RETRY_MS, idleMark).then(() =>
          dispatchQueued({ ...request, itemId: item.id }, attempt + 1),
        );
      },
    }),
  );
}

/**
 * 发出队里一条；返回的 Promise 在本次出队流程结束（已交给 `sendMessage` 或已放弃）时完成。
 * `attempt` 只在内部重投时递增。
 */
export async function dispatchQueued(request: QueueDispatchRequest, attempt = 0): Promise<void> {
  const { threadId, itemId, canSend } = request;
  if (inFlight.has(threadId)) return;
  inFlight.add(threadId);
  try {
    for (let tries = attempt; ; tries += 1) {
      if (tries >= QUEUE_STREAM_ACTIVE_MAX_ATTEMPTS) {
        pauseQueue(threadId, "Host 上一轮迟迟未收尾");
        return;
      }
      if (!canSend()) return;
      const idleMark = threadIdleMark(threadId);
      if (!(await hostThreadBusy(threadId))) {
        if (!canSend()) return;
        const queue = useQueuedMessageStore.getState();
        const current = queue.queueByThread[threadId] ?? [];
        const index = itemId ? current.findIndex((entry) => entry.id === itemId) : 0;
        const item = index >= 0 ? queue.take(threadId, itemId) : undefined;
        if (item) sendTaken(request, item, index, tries);
        return;
      }
      await waitForThreadIdle(threadId, QUEUE_STREAM_ACTIVE_RETRY_MS, idleMark);
    }
  } finally {
    inFlight.delete(threadId);
  }
}

export function resetQueueDispatchForTests(): void {
  inFlight.clear();
}
