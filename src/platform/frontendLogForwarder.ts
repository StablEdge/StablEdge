/**
 * 把前端 warn / error 批量转发到宿主 host.log（`app_frontend_log`）。
 *
 * 为什么要批量 + 节流 + 合并：撤回、重连这类失败路径常在循环里连发同一条告警，逐条 IPC
 * 会刷盘也会抢主线程。这里按"相同级别 + 相同正文"合并计数，攒够一批或到时间才发一次，
 * 两次发送之间至少隔 `FRONTEND_LOG_MIN_SEND_INTERVAL_MS`。
 *
 * 为什么转发失败只计数：转发器是 logger 的下游，失败时若再走 logger 记错误，
 * 错误又会进入转发队列，宿主不可用时就成了死循环。这里绝不调用 logger / console，
 * 失败只累加 `failedBatches`；同步发送期间新进的日志一律丢弃，防止 invoke 层的告警回灌。
 *
 * 入参已经过 `log.ts` 的脱敏管道，这里只负责截断与搬运。
 */
import {
  FRONTEND_LOG_DROPPED_PREFIX,
  FRONTEND_LOG_FLUSH_INTERVAL_MS,
  FRONTEND_LOG_LEVEL,
  FRONTEND_LOG_MAX_BATCH_ENTRIES,
  FRONTEND_LOG_MAX_MESSAGE_CHARS,
  FRONTEND_LOG_MAX_PENDING_ENTRIES,
  FRONTEND_LOG_MIN_SEND_INTERVAL_MS,
  FRONTEND_LOG_TRUNCATION_SUFFIX,
  type FrontendLogLevel,
} from "./frontendLogConstants";

/** 发往宿主的一条日志；字段与 Rust `FrontendLogEntry` 一致。 */
export type FrontendLogEntry = {
  level: FrontendLogLevel;
  message: string;
  count: number;
};

export type FrontendLogSend = (entries: FrontendLogEntry[]) => Promise<unknown>;

export type FrontendLogForwarderDeps = {
  send: FrontendLogSend;
  now?: () => number;
};

export type FrontendLogForwarderStats = {
  /** 发送失败（宿主拒绝 / IPC 异常）而被丢弃的批次数。 */
  failedBatches: number;
  /** 待发队列溢出或发送期间回灌而被丢弃的条数（含合并次数）。 */
  droppedEntries: number;
};

export type FrontendLogForwarder = {
  enqueue: (level: FrontendLogLevel, message: string) => void;
  /** 立即发送（忽略节流）；页面卸载时调用。 */
  flushNow: () => void;
  stats: () => FrontendLogForwarderStats;
  pendingCount: () => number;
};

const KEY_SEPARATOR = "\u0000";

export function truncateLogMessage(message: string): string {
  const chars = Array.from(message);
  if (chars.length <= FRONTEND_LOG_MAX_MESSAGE_CHARS) return message;
  return chars.slice(0, FRONTEND_LOG_MAX_MESSAGE_CHARS).join("") + FRONTEND_LOG_TRUNCATION_SUFFIX;
}

export function createFrontendLogForwarder(deps: FrontendLogForwarderDeps): FrontendLogForwarder {
  const now = deps.now ?? Date.now;
  const pending = new Map<string, FrontendLogEntry>();
  let droppedSinceLastSend = 0;
  let failedBatches = 0;
  let droppedTotal = 0;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let inFlight = false;
  let sendingSync = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerDueAt = Number.POSITIVE_INFINITY;

  /**
   * 回灌丢弃不生成汇总行：否则宿主不可用时"发送 → 回灌 → 汇总行 → 再发送"会自我维持。
   */
  const drop = (reportInBatch: boolean) => {
    droppedTotal += 1;
    if (reportInBatch) droppedSinceLastSend += 1;
  };

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    timerDueAt = Number.POSITIVE_INFINITY;
  };

  /** 已有更早的定时器就保留；攻满一批时把定时器提前到节流窗口结束。 */
  const schedule = (delayMs: number) => {
    const dueAt = now() + delayMs;
    if (timer !== null && timerDueAt <= dueAt) return;
    clearTimer();
    timerDueAt = dueAt;
    timer = setTimeout(() => {
      timer = null;
      timerDueAt = Number.POSITIVE_INFINITY;
      flush(false);
    }, delayMs);
  };

  const takeBatch = (): FrontendLogEntry[] => {
    const batch: FrontendLogEntry[] = [];
    for (const [key, entry] of pending) {
      if (batch.length >= FRONTEND_LOG_MAX_BATCH_ENTRIES) break;
      batch.push(entry);
      pending.delete(key);
    }
    if (droppedSinceLastSend > 0 && batch.length < FRONTEND_LOG_MAX_BATCH_ENTRIES) {
      batch.push({
        level: FRONTEND_LOG_LEVEL.WARN,
        message: `${FRONTEND_LOG_DROPPED_PREFIX} ${droppedSinceLastSend}`,
        count: 1,
      });
      droppedSinceLastSend = 0;
    }
    return batch;
  };

  const dispatch = (batch: FrontendLogEntry[]) => {
    lastSentAt = now();
    inFlight = true;
    let result: Promise<unknown>;
    sendingSync = true;
    try {
      result = Promise.resolve(deps.send(batch));
    } catch {
      result = Promise.reject(new Error("send threw"));
    } finally {
      sendingSync = false;
    }
    result
      .catch(() => {
        failedBatches += 1;
      })
      .finally(() => {
        inFlight = false;
        if (pending.size > 0 || droppedSinceLastSend > 0)
          schedule(FRONTEND_LOG_MIN_SEND_INTERVAL_MS);
      });
  };

  function flush(force: boolean) {
    if (pending.size === 0 && droppedSinceLastSend === 0) return;
    if (!force) {
      if (inFlight) return;
      const wait = lastSentAt + FRONTEND_LOG_MIN_SEND_INTERVAL_MS - now();
      if (wait > 0) {
        schedule(wait);
        return;
      }
    }
    clearTimer();
    dispatch(takeBatch());
  }

  const enqueue = (level: FrontendLogLevel, message: string) => {
    if (sendingSync) {
      drop(false);
      return;
    }
    const text = truncateLogMessage(message);
    const key = `${level}${KEY_SEPARATOR}${text}`;
    const existing = pending.get(key);
    if (existing) {
      existing.count += 1;
    } else if (pending.size >= FRONTEND_LOG_MAX_PENDING_ENTRIES) {
      drop(true);
    } else {
      pending.set(key, { level, message: text, count: 1 });
    }
    if (pending.size >= FRONTEND_LOG_MAX_BATCH_ENTRIES) {
      flush(false);
    } else {
      schedule(FRONTEND_LOG_FLUSH_INTERVAL_MS);
    }
  };

  return {
    enqueue,
    flushNow: () => flush(true),
    stats: () => ({ failedBatches, droppedEntries: droppedTotal }),
    pendingCount: () => pending.size,
  };
}
