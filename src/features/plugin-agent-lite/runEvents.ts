/**
 * `agent.lite.run` 事件出口（契约 §4.1）。
 *
 * - 出口（sink）由 bridge 线安装：它知道哪个界面实例还开着，实例已关就丢弃。没装出口时事件直接丢。
 * - 事件一律**异步**派发：先进先出地排进一个队列，下一个宏任务再交给出口。`sendPluginAgentLite`
 *   返回值总是先于这一轮的任何事件到达调用方（`queued` / `started` 不会抢在返回值前面）。
 * - queued / started 由排队发；delta、tool、waiting 与终态（completed / failed / stopped / rejected）
 *   都经 `runObservation` 出；终态一律经 `emitRunTerminal`，每一轮恰好一个。
 */
import { logger } from "../../platform/log";
import type { PluginAgentLiteEventSink, PluginAgentLiteRunEvent } from "./types";

interface PendingEvent {
  instanceId: string;
  event: PluginAgentLiteRunEvent;
}

/** 派发放到下一个宏任务：等调用方的 await 链（微任务）先走完。 */
const NEXT_MACROTASK_DELAY_MS = 0;

let sink: PluginAgentLiteEventSink | null = null;
const pending: PendingEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  flushTimer = null;
  const batch = pending.splice(0, pending.length);
  for (const { instanceId, event } of batch) {
    if (!sink) return;
    try {
      sink(instanceId, event);
    } catch (error: unknown) {
      logger.warn(
        `[plugin-agent-lite] 事件派发失败 run=${event.runId} phase=${event.phase}:`,
        error,
      );
    }
  }
}

/** 安装事件出口；返回卸载函数（只卸掉自己装的那个）。 */
export function installPluginAgentLiteEventSink(next: PluginAgentLiteEventSink): () => void {
  sink = next;
  return () => {
    if (sink === next) sink = null;
  };
}

/** 发一条事件给发起这一轮的界面实例；按调用顺序、在下一个宏任务里派发。 */
export function emitPluginAgentLiteRunEvent(
  instanceId: string,
  event: PluginAgentLiteRunEvent,
): void {
  pending.push({ instanceId, event });
  flushTimer ??= setTimeout(flush, NEXT_MACROTASK_DELAY_MS);
}

/** 账号切换 / 单测：丢掉还没派发的事件，出口保留。 */
export function resetPluginAgentLiteRunEvents(): void {
  pending.length = 0;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
}
