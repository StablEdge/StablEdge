/**
 * 预发送队列的持久化：类型、存储适配与逐条校验（从 `queuedMessageStore` 下沉）。
 *
 * 只落 `queueByThread`；回调、插件绑定等不可序列化或必须即时签发的字段在落盘前剥掉。
 */
import type { StateStorage } from "zustand/middleware";
import type { SendMessageOptions } from "../entities/chat/segmentTypes";
import { scopedPersistStorage } from "../platform/scopedStorage";
import { logger } from "../platform/log";

/** 插件绑定必须在真正发送的那一刻由宿主状态签发，不能存下来晚些再用。 */
export type QueuedSendOptions = Omit<SendMessageOptions, "pluginBindings">;

export interface QueuedMessage {
  id: string;
  options: QueuedSendOptions;
}

export type QueueByThread = Record<string, QueuedMessage[]>;

export const queueStorage: StateStorage = {
  getItem: (name) => {
    try {
      return scopedPersistStorage.getItem(name);
    } catch (error) {
      logger.warn("queued messages could not be restored", error);
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      scopedPersistStorage.setItem(name, value);
    } catch (error) {
      // 配额或存储不可用不能阻断当次排队；内存里的消息仍可正常发送。
      logger.warn("queued messages could not be persisted", error);
    }
  },
  removeItem: (name) => {
    try {
      scopedPersistStorage.removeItem(name);
    } catch (error) {
      logger.warn("persisted queued messages could not be removed", error);
    }
  },
};

/** 去掉回调与插件绑定后的可落盘参数；「未发出」消息（features/chat/outbox）同形落库。 */
export function persistenceOptions(options: QueuedSendOptions): QueuedSendOptions {
  const {
    onUserSegmentSaved: _onUserSegmentSaved,
    onRejected: _onRejected,
    isAbandoned: _isAbandoned,
    ...serializable
  } = options;
  const { pluginBindings: _pluginBindings, ...safe } = serializable as typeof serializable & {
    pluginBindings?: unknown;
  };
  return safe;
}

function persistedItem(item: QueuedMessage): QueuedMessage {
  return { ...item, options: persistenceOptions(item.options) };
}

export function nonEmptyQueues(queueByThread: QueueByThread): QueueByThread {
  return Object.fromEntries(
    Object.entries(queueByThread)
      .filter(([, queue]) => queue.length > 0)
      .map(([threadId, queue]) => [threadId, queue.map(persistedItem)]),
  );
}

function isQueuedMessage(value: unknown): value is QueuedMessage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { id?: unknown; options?: unknown };
  if (typeof candidate.id !== "string" || !candidate.options) return false;
  if (typeof candidate.options !== "object") return false;
  return typeof (candidate.options as { content?: unknown }).content === "string";
}

/** 持久化数据逐条校验；损坏的一条不应拖垮同对话的其它排队消息。 */
export function persistedQueues(value: unknown): QueueByThread {
  if (!value || typeof value !== "object") return {};
  const candidate = (value as { queueByThread?: unknown }).queueByThread;
  if (!candidate || typeof candidate !== "object") return {};
  const result: QueueByThread = {};
  for (const [threadId, entries] of Object.entries(candidate)) {
    if (!threadId || !Array.isArray(entries)) continue;
    const queue = entries.filter(isQueuedMessage).map(persistedItem);
    if (queue.length > 0) result[threadId] = queue;
  }
  return result;
}
