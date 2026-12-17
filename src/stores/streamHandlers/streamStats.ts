/**
 * 每轮流式的到达节奏与主线程长任务统计（性能方案阶段 0，见
 * `docs/fix&optimize/对话窗口性能结构改造方案.md` 1.3）。
 *
 * 用来回答"模型代理是不是逐 token 下发"与"流式期间主线程卡了多少"：
 * 正文帧（token / thinking）的条数、字符数、帧间隔 p50 / p95 / 最大值、首帧距本轮
 * 第一个事件的时间，以及期间 >50ms 的长任务次数与总时长。终止帧时打一条
 * `[chat:trace] stream.stats`：dev 下桥到宿主日志，打包版留在控制台。
 */
import { logger } from "../../platform/log";
import { CHAT_TRACE_PREFIX } from "../../features/chat/render-window/trace";
import { noteStreamEventRate } from "../../features/diagnostics/renderer-health/streamEventRate";

interface StreamStats {
  threadId: string;
  startedAt: number;
  firstTextAt: number | null;
  lastTextAt: number | null;
  textFrames: number;
  textChars: number;
  gaps: number[];
  longTasks: number;
  longTaskMs: number;
}

export interface StreamStatsSummary {
  threadId: string;
  durationMs: number;
  firstTextMs: number | null;
  textFrames: number;
  textChars: number;
  gapP50Ms: number | null;
  gapP95Ms: number | null;
  gapMaxMs: number | null;
  longTasks: number;
  longTaskMs: number;
}

const _active = new Map<string, StreamStats>();
let _longTaskObserver: PerformanceObserver | null = null;

function now(): number {
  return performance.now();
}

function ensureLongTaskObserver() {
  if (_longTaskObserver || typeof PerformanceObserver === "undefined") return;
  if (!PerformanceObserver.supportedEntryTypes?.includes("longtask")) return;
  _longTaskObserver = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      for (const stats of _active.values()) {
        stats.longTasks += 1;
        stats.longTaskMs += entry.duration;
      }
    }
  });
  _longTaskObserver.observe({ type: "longtask" });
}

function releaseLongTaskObserver() {
  if (_active.size > 0 || !_longTaskObserver) return;
  _longTaskObserver.disconnect();
  _longTaskObserver = null;
}

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, index)]);
}

/** 记录一个到达的事件；`text` 为正文帧的内容（非正文帧传 undefined）。 */
export function noteStreamEvent(key: string, threadId: string, text: string | undefined): void {
  noteStreamEventRate(threadId);
  let stats = _active.get(key);
  if (!stats) {
    stats = {
      threadId,
      startedAt: now(),
      firstTextAt: null,
      lastTextAt: null,
      textFrames: 0,
      textChars: 0,
      gaps: [],
      longTasks: 0,
      longTaskMs: 0,
    };
    _active.set(key, stats);
    ensureLongTaskObserver();
  }
  if (!text) return;
  const at = now();
  if (stats.lastTextAt !== null) stats.gaps.push(at - stats.lastTextAt);
  else stats.firstTextAt = at;
  stats.lastTextAt = at;
  stats.textFrames += 1;
  stats.textChars += text.length;
}

/** 终止帧：汇总、打日志并清掉该轮记录。没有记录时返回 null。 */
export function finishStreamStats(key: string): StreamStatsSummary | null {
  const stats = _active.get(key);
  if (!stats) return null;
  _active.delete(key);
  releaseLongTaskObserver();
  const sorted = [...stats.gaps].sort((a, b) => a - b);
  const summary: StreamStatsSummary = {
    threadId: stats.threadId,
    durationMs: Math.round(now() - stats.startedAt),
    firstTextMs:
      stats.firstTextAt === null ? null : Math.round(stats.firstTextAt - stats.startedAt),
    textFrames: stats.textFrames,
    textChars: stats.textChars,
    gapP50Ms: percentile(sorted, 50),
    gapP95Ms: percentile(sorted, 95),
    gapMaxMs: sorted.length ? Math.round(sorted[sorted.length - 1]) : null,
    longTasks: stats.longTasks,
    longTaskMs: Math.round(stats.longTaskMs),
  };
  logger.info(`${CHAT_TRACE_PREFIX} stream.stats`, summary);
  return summary;
}
