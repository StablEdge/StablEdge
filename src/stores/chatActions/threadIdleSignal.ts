/**
 * 「宿主已注销这条对话的流槽」信号（宿主事件 `agent_thread_idle`，docs/events.md §2.49）。
 *
 * 前端收到终止帧就清掉了 `streamingByThread`，可宿主要等收尾写库后才注销流槽，这段窗口里再发
 * 会被 `AGENT_THREAD_STREAM_ACTIVE` 拒掉。程序化发送方（预发送队列、来信、问题回传、子代理结论、
 * 任务派发）被拒或预判为忙后，用 {@link waitForThreadIdle} 等：宿主一注销就立即重投，没收到事件
 * 就按调用方给的兜底间隔重投（轮询兜底，事件丢了也不会卡住）。
 *
 * 防漏：每条对话记最近一次的 `released_at_ms`（宿主进程内严格递增）。调用方在判忙 / 发送**之前**
 * 用 {@link threadIdleMark} 记一个水位，等待时传进来；事件若在判忙之后、开始等待之前就到了，
 * 水位已经被超过，等待立即返回。水位每轮重取，旧事件不会被反复当成「刚空闲」。
 */
import type { ThreadIdlePayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";

/** 最多记多少条对话的水位；超出时丢掉最久没有释放过的那条（丢了只是退回到兜底轮询）。 */
export const THREAD_IDLE_MARK_LIMIT = 1_000;

/** 等待的结局：收到了该对话的空闲事件 / 到了兜底间隔。 */
export const THREAD_IDLE_WAKE = {
  IDLE: "idle",
  FALLBACK: "fallback",
} as const;
export type ThreadIdleWake = (typeof THREAD_IDLE_WAKE)[keyof typeof THREAD_IDLE_WAKE];

/** 每条对话最近一次的 `released_at_ms`；Map 的插入顺序即最近释放顺序（更新时先删后插）。 */
const lastReleasedAt = new Map<string, number>();
const waiters = new Map<string, Set<() => void>>();
let listening = false;

/** 记一次宿主空闲事件：不比已记水位新的（重复 / 乱序）直接丢弃，否则唤醒该对话的全部等待。 */
export function recordThreadIdle(payload: ThreadIdlePayload): void {
  const { thread_id: threadId, released_at_ms: releasedAt } = payload;
  if (!threadId || typeof releasedAt !== "number") return;
  if (releasedAt <= (lastReleasedAt.get(threadId) ?? 0)) return;
  lastReleasedAt.delete(threadId);
  lastReleasedAt.set(threadId, releasedAt);
  if (lastReleasedAt.size > THREAD_IDLE_MARK_LIMIT) {
    const oldest = lastReleasedAt.keys().next().value;
    if (oldest !== undefined) lastReleasedAt.delete(oldest);
  }
  for (const wake of [...(waiters.get(threadId) ?? [])]) wake();
}

/** 订阅宿主事件（每个窗口一次，随窗口存活）；订阅失败只记日志，等待退回纯兜底轮询。 */
export function ensureThreadIdleListener(): void {
  if (listening) return;
  listening = true;
  listenHostEvent(EVENT.HOST.AGENT_THREAD_IDLE, (event) => recordThreadIdle(event.payload)).catch(
    (error: unknown) => logger.warn("[send] 订阅 agent_thread_idle 失败，退回兜底轮询:", error),
  );
}

/** 该对话当前的空闲水位；在判忙或发送之前取，等待时作为 `since` 传给 {@link waitForThreadIdle}。 */
export function threadIdleMark(threadId: string): number {
  ensureThreadIdleListener();
  return lastReleasedAt.get(threadId) ?? 0;
}

/**
 * 等 `threadId` 在水位 `since` 之后出现宿主空闲事件，或等满 `fallbackMs`，先到者为准。
 * 别的对话的空闲事件不会唤醒这里。`since` 缺省为调用时的水位（只等以后的事件）。
 */
export function waitForThreadIdle(
  threadId: string,
  fallbackMs: number,
  since: number = threadIdleMark(threadId),
): Promise<ThreadIdleWake> {
  ensureThreadIdleListener();
  if ((lastReleasedAt.get(threadId) ?? 0) > since) {
    return Promise.resolve(THREAD_IDLE_WAKE.IDLE);
  }
  return new Promise((resolve) => {
    const pending = waiters.get(threadId) ?? new Set<() => void>();
    waiters.set(threadId, pending);
    const finish = (wake: ThreadIdleWake) => {
      clearTimeout(timer);
      pending.delete(onIdle);
      if (pending.size === 0 && waiters.get(threadId) === pending) waiters.delete(threadId);
      resolve(wake);
    };
    const onIdle = () => finish(THREAD_IDLE_WAKE.IDLE);
    const timer = setTimeout(() => finish(THREAD_IDLE_WAKE.FALLBACK), fallbackMs);
    pending.add(onIdle);
  });
}

/** 单测用：清空水位与等待（不唤醒在途等待），下次使用时重新订阅。 */
export function resetThreadIdleSignalForTests(): void {
  lastReleasedAt.clear();
  waiters.clear();
  listening = false;
}
