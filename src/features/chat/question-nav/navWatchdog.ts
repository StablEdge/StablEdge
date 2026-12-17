/**
 * 问题导航卡死自检：只走现有的前端日志通道（logger → host.log），不新增宿主命令。
 * - longtask：超过阈值的长任务记一条带计数与快照的 trace（限流）。只有主线程恢复后才写得出去。
 * - 熔断：同一个宏任务里循环入口（换窗口 / 程序化滚动 / reveal）累计超过上限即停住并写 warn，
 *   下一个宏任务清零、恢复正常，不永久锁死导航。真死循环时 longtask 永远等不到，靠它兜底。
 * - 心跳：有导航挂载时定期写一条 alive，带 rAF 采样帧数与期间长任务累计时长：帧数为 0 而心跳照常
 *   到达，即 JS 活着、渲染被节流 / 挂起；心跳断了，即 JS 主线程被占满。alive / longtask 带页面
 *   可见性与焦点：页面 hidden 时帧数为 0 是正常节流，visible 时帧数为 0 才指向渲染挂起。
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { FRONTEND_LOG_LEVEL } from "../../../platform/frontendLogConstants";
import { logger } from "../../../platform/log";
import {
  NAV_WATCHDOG_BURST_LIMIT,
  NAV_WATCHDOG_BURST_STALE_MS,
  NAV_WATCHDOG_COUNTER,
  NAV_WATCHDOG_FRAME_PROBE_MS,
  NAV_WATCHDOG_FUSE_LOGS_PER_WINDOW,
  NAV_WATCHDOG_HEARTBEAT_MS,
  NAV_WATCHDOG_LOG_PREFIX,
  NAV_WATCHDOG_LOG_WINDOW_MS,
  NAV_WATCHDOG_LONG_TASK_LOGS_PER_WINDOW,
  NAV_WATCHDOG_LONG_TASK_MS,
  NAV_WATCHDOG_MAX_SNAPSHOTS,
  NAV_WATCHDOG_STACK_FRAMES,
  type NavWatchdogCounter,
  type NavWatchdogPoint,
} from "./navWatchdogConstants";

/** 一个导航实例此刻的状态（进日志）。 */
export interface NavSnapshot {
  activeIdx: number;
  questions: number;
  rows: number;
  start: number;
  end: number;
  scrollTop: number | null;
  clientHeight: number | null;
  scrollHeight: number | null;
  /** checkVisibility()；环境不支持时为 null。 */
  visible: boolean | null;
}

type Handle = unknown;

/**
 * 写日志时页面的可见性与焦点：最小化 / 被遮挡 / 切走时帧数本来就是 0，
 * 要靠它区分「窗口不可见」与「可见却不出帧（渲染挂起）」。没有 document 的环境为 null。
 */
export interface NavPageEnv {
  docVisibility: DocumentVisibilityState | null;
  focused: boolean | null;
}

export interface NavWatchdogDeps {
  now: () => number;
  /** 写进日志的前端墙钟时间：host.log 的时间戳是宿主收到整批的时刻，同批各条只差亚毫秒。 */
  wallTime: () => string;
  setTimer: (fn: () => void, ms: number) => Handle;
  clearTimer: (handle: Handle) => void;
  setRepeat: (fn: () => void, ms: number) => Handle;
  clearRepeat: (handle: Handle) => void;
  /** 环境没有 rAF 时返回 null（心跳的帧数记为 null）。 */
  requestFrame: (fn: () => void) => Handle | null;
  cancelFrame: (handle: Handle) => void;
  /** 订阅长任务（回调参数为时长 ms），返回取消函数；环境不支持时为 null。 */
  observeLongTasks: (onTask: (durationMs: number) => void) => (() => void) | null;
  trace: (message: string, detail: object) => void;
  warn: (message: string, detail: object) => void;
  stack: () => string;
  env: () => NavPageEnv;
}

export interface NavWatchdog {
  /** 只计数（进快照）。 */
  count: (kind: NavWatchdogCounter) => void;
  /** 循环入口调用：返回 false 表示本任务已熔断，调用方就此停住（不换窗口、不滚动）。 */
  guard: (point: NavWatchdogPoint) => boolean;
  /** 注册一个导航实例的快照；第一个注册时启动长任务观察与心跳，最后一个注销时全部停掉。 */
  attach: (snapshot: () => NavSnapshot) => () => void;
}

/** 限流：窗口内已写满 limit 条时返回 false，否则占一个名额。 */
function takeSlot(times: number[], now: number, limit: number): boolean {
  while (times.length > 0 && now - times[0] >= NAV_WATCHDOG_LOG_WINDOW_MS) times.shift();
  if (times.length >= limit) return false;
  times.push(now);
  return true;
}

export function createNavWatchdog(deps: NavWatchdogDeps): NavWatchdog {
  const counts: Record<string, number> = {};
  const snapshots = new Set<() => NavSnapshot>();
  const longTaskLogs: number[] = [];
  const fuseLogs = new Map<NavWatchdogPoint, number[]>();
  let burst = 0;
  let burstStart = 0;
  let burstReported = new Set<NavWatchdogPoint>();
  let longTasks = 0;
  let longTaskMs = 0;
  let stopLongTasks: (() => void) | null = null;
  let heartbeat: Handle = null;
  let probeFrame: Handle | null = null;
  let probeTimer: Handle = null;

  const navs = () => [...snapshots].slice(0, NAV_WATCHDOG_MAX_SNAPSHOTS).map((read) => read());
  const resetBurst = () => {
    burst = 0;
    burstReported = new Set();
  };

  const count = (kind: NavWatchdogCounter) => {
    counts[kind] = (counts[kind] ?? 0) + 1;
  };

  const guard = (point: NavWatchdogPoint) => {
    count(point);
    const now = deps.now();
    if (burst > 0 && now - burstStart >= NAV_WATCHDOG_BURST_STALE_MS) resetBurst();
    if (burst === 0) {
      burstStart = now;
      deps.setTimer(resetBurst, 0);
    }
    burst += 1;
    if (burst <= NAV_WATCHDOG_BURST_LIMIT) return true;
    if (!burstReported.has(point)) {
      burstReported.add(point);
      const times = fuseLogs.get(point) ?? [];
      fuseLogs.set(point, times);
      if (takeSlot(times, now, NAV_WATCHDOG_FUSE_LOGS_PER_WINDOW)) {
        deps.warn(`${NAV_WATCHDOG_LOG_PREFIX} fuse`, {
          at: deps.wallTime(),
          point,
          burst,
          counts: { ...counts },
          navs: navs(),
          stack: deps.stack(),
        });
      }
    }
    return false;
  };

  const onLongTask = (durationMs: number) => {
    longTasks += 1;
    longTaskMs += durationMs;
    if (durationMs < NAV_WATCHDOG_LONG_TASK_MS) return;
    if (!takeSlot(longTaskLogs, deps.now(), NAV_WATCHDOG_LONG_TASK_LOGS_PER_WINDOW)) return;
    deps.trace(`${NAV_WATCHDOG_LOG_PREFIX} longtask`, {
      at: deps.wallTime(),
      durationMs: Math.round(durationMs),
      ...deps.env(),
      counts: { ...counts },
      navs: navs(),
    });
  };

  const finishProbe = (frames: number | null) => {
    if (probeFrame !== null) deps.cancelFrame(probeFrame);
    probeFrame = null;
    probeTimer = null;
    deps.trace(`${NAV_WATCHDOG_LOG_PREFIX} alive`, {
      at: deps.wallTime(),
      frames,
      ...deps.env(),
      probeMs: NAV_WATCHDOG_FRAME_PROBE_MS,
      longTasks,
      longTaskMs: Math.round(longTaskMs),
      counts: { ...counts },
    });
    longTasks = 0;
    longTaskMs = 0;
  };

  const beat = () => {
    if (probeTimer !== null) return;
    let frames = 0;
    const tick = () => {
      frames += 1;
      probeFrame = deps.requestFrame(tick);
    };
    probeFrame = deps.requestFrame(tick);
    const sampled = probeFrame !== null;
    probeTimer = deps.setTimer(
      () => finishProbe(sampled ? frames : null),
      NAV_WATCHDOG_FRAME_PROBE_MS,
    );
  };

  const start = () => {
    stopLongTasks = deps.observeLongTasks(onLongTask);
    heartbeat = deps.setRepeat(beat, NAV_WATCHDOG_HEARTBEAT_MS);
  };

  const stop = () => {
    stopLongTasks?.();
    stopLongTasks = null;
    deps.clearRepeat(heartbeat);
    heartbeat = null;
    if (probeTimer !== null) deps.clearTimer(probeTimer);
    if (probeFrame !== null) deps.cancelFrame(probeFrame);
    probeTimer = null;
    probeFrame = null;
  };

  const attach = (snapshot: () => NavSnapshot) => {
    snapshots.add(snapshot);
    if (snapshots.size === 1) start();
    return () => {
      if (!snapshots.delete(snapshot)) return;
      if (snapshots.size === 0) stop();
    };
  };

  return { count, guard, attach };
}

function captureStack(): string {
  const lines = (new Error().stack ?? "").split("\n").slice(1, 1 + NAV_WATCHDOG_STACK_FRAMES);
  return lines.map((line) => line.trim()).join(" | ");
}

function readPageEnv(): NavPageEnv {
  if (typeof document === "undefined") return { docVisibility: null, focused: null };
  return { docVisibility: document.visibilityState, focused: document.hasFocus() };
}

function observeLongTasks(onTask: (durationMs: number) => void): (() => void) | null {
  if (typeof PerformanceObserver === "undefined") return null;
  if (!PerformanceObserver.supportedEntryTypes?.includes("longtask")) return null;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) onTask(entry.duration);
  });
  observer.observe({ type: "longtask" });
  return () => observer.disconnect();
}

/**
 * 浏览器里的实现；全局在调用时才取，测试里 vi.stubGlobal 照样生效。每条自检日志写完就 flush：
 * 转发器平时按 2s 定时器批量发，页面隐藏久了定时器会被限流到分钟级，心跳不能卡在缓冲区里。
 */
export const browserNavWatchdogDeps: NavWatchdogDeps = {
  now: () => performance.now(),
  wallTime: () => new Date().toISOString(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setRepeat: (fn, ms) => setInterval(fn, ms),
  clearRepeat: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
  requestFrame: (fn) =>
    typeof requestAnimationFrame === "function" ? requestAnimationFrame(fn) : null,
  cancelFrame: (handle) => cancelAnimationFrame(handle as number),
  observeLongTasks,
  trace: (message, detail) => {
    logger.hostTrace(FRONTEND_LOG_LEVEL.INFO, message, detail);
    logger.flushToHost();
  },
  warn: (message, detail) => {
    logger.warn(message, detail);
    logger.flushToHost();
  },
  stack: captureStack,
  env: readPageEnv,
};

/** 全部导航实例共用一个：熔断按宏任务计，与哪个导航无关。 */
export const navWatchdog = createNavWatchdog(browserNavWatchdogDeps);

/** 快照里除 nav 的 DOM 读数之外的部分（来自导航的 props / 行模型 / 虚拟窗口）。 */
export type NavSnapshotState = Pick<
  NavSnapshot,
  "activeIdx" | "questions" | "rows" | "start" | "end"
>;

export function readNavSnapshot(nav: HTMLElement | null, state: NavSnapshotState): NavSnapshot {
  return {
    ...state,
    scrollTop: nav ? nav.scrollTop : null,
    clientHeight: nav ? nav.clientHeight : null,
    scrollHeight: nav ? nav.scrollHeight : null,
    visible: nav && typeof nav.checkVisibility === "function" ? nav.checkVisibility() : null,
  };
}

/** 导航每次渲染计一次数；挂载期间注册快照（读最新状态），卸载时注销，最后一个注销即停心跳。 */
export function useNavWatchdog(
  navRef: React.RefObject<HTMLElement | null>,
  state: NavSnapshotState,
): void {
  navWatchdog.count(NAV_WATCHDOG_COUNTER.RENDER);
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  useEffect(
    () => navWatchdog.attach(() => readNavSnapshot(navRef.current, stateRef.current)),
    [navRef],
  );
}
