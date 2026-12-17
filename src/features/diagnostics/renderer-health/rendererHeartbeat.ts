/**
 * 工作区窗口的渲染心跳：每 {@link RENDERER_HEARTBEAT_INTERVAL_MS} 把 JS 堆、DOM 节点数、长任务时长、
 * 每路流事件数发给宿主（`diagnostics_renderer_heartbeat`）。
 *
 * 心跳本身就是探针：主线程卡住时定时器不跑、心跳不到，宿主那边超时就记一条 `renderer_stall`
 * 退出原因事件，并把最后一次心跳的数据写进 host.log（见 `app_lifecycle::renderer_heartbeat`）。
 * 页面可见性变化时立刻补发一次，宿主据此切换「可见 / 隐藏」两档超时。
 *
 * 逻辑与浏览器 API 分开：`createRendererHeartbeat` 只认注入的依赖，`installRendererHeartbeat`
 * 负责接上真实的定时器、PerformanceObserver 与可见性事件。
 */
import type { RendererHeartbeat } from "../../../api/diagnostics";
import { describeLongFrame, type LongFrameLike } from "./longFrameSource";
import { setStreamEventRateEnabled, takeStreamEventRates } from "./streamEventRate";

/** 心跳间隔（与宿主 `HEARTBEAT_EXPECTED_INTERVAL` 一致；宿主可见时 90 秒没收到算卡死）。 */
export const RENDERER_HEARTBEAT_INTERVAL_MS = 30_000;
/** 每次心跳最多带几路流（与宿主 `MAX_STREAMS` 一致）。 */
export const RENDERER_HEARTBEAT_MAX_STREAMS = 8;

const MB = 1024 * 1024;
/**
 * JS 堆超过它就提示用户重新加载：11-27 的渲染进程崩溃发生在堆 2.8～3.4GB、V8 上限 4.19GB 时（INC-20261128-01）。
 * 只提示不打断；一次越线只提示一次，回落到 {@link HIGH_HEAP_REARM_BYTES} 以下才重新生效。
 */
export const HIGH_HEAP_WARN_BYTES = 3200 * MB;
/** 堆回落到它以下，下一次越过 {@link HIGH_HEAP_WARN_BYTES} 时再提示（避免在阈值附近反复弹）。 */
export const HIGH_HEAP_REARM_BYTES = 2800 * MB;
const LONG_TASK_ENTRY = "longtask";
const LONG_FRAME_ENTRY = "long-animation-frame";
/** u32 上限，防止异常值让宿主反序列化失败。 */
const U32_MAX = 0xffff_ffff;

export interface HeapReading {
  usedBytes: number;
  limitBytes: number;
}

export interface RendererHeartbeatDeps {
  send(sample: RendererHeartbeat): Promise<void>;
  now(): number;
  readHeap(): HeapReading | null;
  countDomNodes(): number;
  isVisible(): boolean;
  /** 堆越过 {@link HIGH_HEAP_WARN_BYTES} 时调一次（不传就不提示）。 */
  onHighHeap?(heap: HeapReading): void;
}

export interface RendererHeartbeatController {
  /** 记一次长任务（毫秒）。 */
  noteLongTask(durationMs: number): void;
  /** 记一条长帧；只留本周期最长的一条，发心跳时才压成描述。 */
  noteLongFrame(frame: LongFrameLike): void;
  /** 立刻发一次心跳并开始新周期。 */
  beat(): void;
}

function clampU32(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.round(value), U32_MAX);
}

export function createRendererHeartbeat(deps: RendererHeartbeatDeps): RendererHeartbeatController {
  let longTaskMs = 0;
  let longTaskMaxMs = 0;
  let longestFrame: LongFrameLike | null = null;
  let lastBeatAt: number | null = null;
  let highHeapNotified = false;

  const watchHeap = (heap: HeapReading | null) => {
    if (!heap) return;
    if (heap.usedBytes < HIGH_HEAP_REARM_BYTES) highHeapNotified = false;
    if (highHeapNotified || heap.usedBytes < HIGH_HEAP_WARN_BYTES) return;
    highHeapNotified = true;
    try {
      deps.onHighHeap?.(heap);
    } catch {
      // 提示失败不能拖垮心跳本身（心跳停了宿主会误判卡死）。
    }
  };

  return {
    noteLongTask(durationMs) {
      if (!Number.isFinite(durationMs) || durationMs <= 0) return;
      longTaskMs += durationMs;
      if (durationMs > longTaskMaxMs) longTaskMaxMs = durationMs;
    },
    noteLongFrame(frame) {
      if (!Number.isFinite(frame.duration)) return;
      if (!longestFrame || frame.duration > longestFrame.duration) longestFrame = frame;
    },
    beat() {
      const at = deps.now();
      const heap = deps.readHeap();
      const sample: RendererHeartbeat = {
        heap_used_mb: heap ? clampU32(heap.usedBytes / MB) : null,
        heap_limit_mb: heap ? clampU32(heap.limitBytes / MB) : null,
        dom_nodes: clampU32(deps.countDomNodes()),
        long_task_ms: clampU32(longTaskMs),
        long_task_max_ms: clampU32(longTaskMaxMs),
        interval_ms: lastBeatAt === null ? 0 : clampU32(at - lastBeatAt),
        long_task_top: longestFrame ? describeLongFrame(longestFrame) : null,
        visible: deps.isVisible(),
        streams: takeStreamEventRates(RENDERER_HEARTBEAT_MAX_STREAMS).map((r) => ({
          thread_id: r.thread_id,
          events: clampU32(r.events),
        })),
      };
      longTaskMs = 0;
      longTaskMaxMs = 0;
      longestFrame = null;
      lastBeatAt = at;
      watchHeap(heap);
      // 诊断通道：发送失败不重试、不记日志（记日志本身也走宿主命令，宿主不通时只会再失败一次）。
      void deps.send(sample).catch(() => undefined);
    },
  };
}

/** Chromium 的非标准 `performance.memory`；WebView2 提供，其它运行时可能没有。 */
interface ChromiumPerformanceMemory {
  usedJSHeapSize: number;
  jsHeapSizeLimit: number;
}

function readChromiumHeap(): HeapReading | null {
  const memory = (performance as Performance & { memory?: ChromiumPerformanceMemory }).memory;
  if (!memory || typeof memory.usedJSHeapSize !== "number") return null;
  return { usedBytes: memory.usedJSHeapSize, limitBytes: memory.jsHeapSizeLimit };
}

function observeEntries(
  type: string,
  onEntry: (entry: PerformanceEntry) => void,
): PerformanceObserver | null {
  if (typeof PerformanceObserver === "undefined") return null;
  if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return null;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) onEntry(entry);
  });
  observer.observe({ type });
  return observer;
}

let installed: (() => void) | null = null;

/**
 * 在当前页面装上心跳（整个页面生命周期一次；重复调用无效）。返回卸载函数，供测试与热更新用。
 * 调用方负责只在工作区窗口调用（见 `index.ts`）。
 */
export function installRendererHeartbeat(
  send: (sample: RendererHeartbeat) => Promise<void>,
  onHighHeap?: (heap: HeapReading) => void,
): () => void {
  if (installed) return installed;
  const controller = createRendererHeartbeat({
    send,
    onHighHeap,
    now: () => performance.now(),
    readHeap: readChromiumHeap,
    countDomNodes: () => document.getElementsByTagName("*").length,
    isVisible: () => document.visibilityState !== "hidden",
  });
  setStreamEventRateEnabled(true);

  // 运行时不支持某类记录时心跳照发，对应字段为 0 / null。
  const observers = [
    observeEntries(LONG_TASK_ENTRY, (entry) => controller.noteLongTask(entry.duration)),
    observeEntries(LONG_FRAME_ENTRY, (entry) => controller.noteLongFrame(entry as LongFrameLike)),
  ];

  const onVisibility = () => controller.beat();
  document.addEventListener("visibilitychange", onVisibility);
  const timer = window.setInterval(() => controller.beat(), RENDERER_HEARTBEAT_INTERVAL_MS);
  controller.beat();

  installed = () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    for (const observer of observers) observer?.disconnect();
    setStreamEventRateEnabled(false);
    installed = null;
  };
  return installed;
}
