/**
 * 每路流的事件计数，供渲染心跳带上「上一个心跳周期里谁在刷屏」。
 *
 * 在 `handleStreamEvent` 的热路径上调用（经 `streamStats.noteStreamEvent`），所以只做一次 Map 自增；
 * 心跳没装（单测、插件窗口、浏览器预览）时直接返回，不留任何状态。
 */

/** 一个周期内最多记几路，防止异常输入把 Map 撑大（正常同时在流的对话远少于此）。 */
const MAX_TRACKED_STREAMS = 256;

let enabled = false;
const counts = new Map<string, number>();

/** 由 `installRendererHeartbeat` 打开；关掉时清空。 */
export function setStreamEventRateEnabled(on: boolean): void {
  enabled = on;
  if (!on) counts.clear();
}

export function noteStreamEventRate(threadId: string): void {
  if (!enabled) return;
  const prev = counts.get(threadId);
  if (prev === undefined) {
    if (counts.size >= MAX_TRACKED_STREAMS) return;
    counts.set(threadId, 1);
  } else {
    counts.set(threadId, prev + 1);
  }
}

export interface StreamEventRate {
  thread_id: string;
  events: number;
}

/** 取出本周期计数（按事件数从多到少，最多 `limit` 路）并清零。 */
export function takeStreamEventRates(limit: number): StreamEventRate[] {
  const rates = [...counts.entries()]
    .map(([thread_id, events]) => ({ thread_id, events }))
    .sort((a, b) => b.events - a.events || a.thread_id.localeCompare(b.thread_id))
    .slice(0, limit);
  counts.clear();
  return rates;
}
