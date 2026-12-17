// @vitest-environment jsdom
/**
 * 问题导航卡死自检：长任务过滤与限流、熔断触发 / 下一个宏任务清零 / 兜底过期、心跳的启停与帧数采样，
 * 以及 useNavWatchdog 卸载时不留定时器。
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createNavWatchdog,
  useNavWatchdog,
  type NavPageEnv,
  type NavSnapshot,
  type NavWatchdogDeps,
} from "./navWatchdog";
import {
  NAV_WATCHDOG_BURST_LIMIT,
  NAV_WATCHDOG_BURST_STALE_MS,
  NAV_WATCHDOG_FRAME_PROBE_MS,
  NAV_WATCHDOG_FUSE_LOGS_PER_WINDOW,
  NAV_WATCHDOG_HEARTBEAT_MS,
  NAV_WATCHDOG_LOG_WINDOW_MS,
  NAV_WATCHDOG_LONG_TASK_LOGS_PER_WINDOW,
  NAV_WATCHDOG_LONG_TASK_MS,
  NAV_WATCHDOG_POINT,
} from "./navWatchdogConstants";

type Logged = [message: string, detail: Record<string, unknown>];

const SNAPSHOT: NavSnapshot = {
  activeIdx: 2999,
  questions: 3000,
  rows: 3005,
  start: 2970,
  end: 3005,
  scrollTop: 14764,
  clientHeight: 400,
  scrollHeight: 15164,
  visible: true,
};

/** 手动驱动的时钟、定时器、rAF 与长任务源。 */
const VISIBLE_ENV: NavPageEnv = { docVisibility: "visible", focused: true };
const HIDDEN_ENV: NavPageEnv = { docVisibility: "hidden", focused: false };

function harness({
  frames = true,
  env = VISIBLE_ENV,
}: { frames?: boolean; env?: NavPageEnv } = {}) {
  let clock = 0;
  let nextId = 0;
  const timeouts = new Map<number, () => void>();
  const repeats = new Map<number, () => void>();
  const frameQueue = new Map<number, () => void>();
  let longTask: ((durationMs: number) => void) | null = null;
  const traces: Logged[] = [];
  const warns: Logged[] = [];
  const deps: NavWatchdogDeps = {
    now: () => clock,
    wallTime: () => "2026-11-09T00:00:00.000Z",
    setTimer: (fn) => {
      timeouts.set(++nextId, fn);
      return nextId;
    },
    clearTimer: (handle) => timeouts.delete(handle as number),
    setRepeat: (fn) => {
      repeats.set(++nextId, fn);
      return nextId;
    },
    clearRepeat: (handle) => repeats.delete(handle as number),
    requestFrame: (fn) => {
      if (!frames) return null;
      frameQueue.set(++nextId, fn);
      return nextId;
    },
    cancelFrame: (handle) => frameQueue.delete(handle as number),
    observeLongTasks: (onTask) => {
      longTask = onTask;
      return () => {
        longTask = null;
      };
    },
    trace: (message, detail) => traces.push([message, detail as Record<string, unknown>]),
    warn: (message, detail) => warns.push([message, detail as Record<string, unknown>]),
    stack: () => "at scrollTo | at reveal",
    env: () => env,
  };
  return {
    watchdog: createNavWatchdog(deps),
    traces,
    warns,
    advance: (ms: number) => {
      clock += ms;
    },
    /** 跑完当前排队的 setTimeout（即「下一个宏任务」）。 */
    nextTask: () => {
      const due = [...timeouts.values()];
      timeouts.clear();
      due.forEach((fn) => fn());
    },
    beat: () => [...repeats.values()].forEach((fn) => fn()),
    frame: () => {
      const due = [...frameQueue.values()];
      frameQueue.clear();
      due.forEach((fn) => fn());
    },
    longTask: (durationMs: number) => longTask?.(durationMs),
    observing: () => longTask !== null,
    pending: () => ({ timeouts: timeouts.size, repeats: repeats.size, frames: frameQueue.size }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("navWatchdog 长任务", () => {
  it("只记超过阈值的长任务，带计数与导航快照", () => {
    const h = harness();
    h.watchdog.attach(() => SNAPSHOT);
    h.watchdog.guard(NAV_WATCHDOG_POINT.REVEAL);
    h.longTask(NAV_WATCHDOG_LONG_TASK_MS - 1);
    expect(h.traces).toHaveLength(0);
    h.longTask(NAV_WATCHDOG_LONG_TASK_MS + 200);
    expect(h.traces).toHaveLength(1);
    const [message, detail] = h.traces[0];
    expect(message).toBe("[qnav-watchdog] longtask");
    expect(detail).toMatchObject({
      durationMs: NAV_WATCHDOG_LONG_TASK_MS + 200,
      counts: { reveal: 1 },
      navs: [SNAPSHOT],
    });
  });

  it("限流：一个窗口内最多写 5 条，窗口过去后恢复", () => {
    const h = harness();
    h.watchdog.attach(() => SNAPSHOT);
    for (let i = 0; i < NAV_WATCHDOG_LONG_TASK_LOGS_PER_WINDOW + 3; i += 1) {
      h.longTask(NAV_WATCHDOG_LONG_TASK_MS * 2);
    }
    expect(h.traces).toHaveLength(NAV_WATCHDOG_LONG_TASK_LOGS_PER_WINDOW);
    h.advance(NAV_WATCHDOG_LOG_WINDOW_MS);
    h.longTask(NAV_WATCHDOG_LONG_TASK_MS * 2);
    expect(h.traces).toHaveLength(NAV_WATCHDOG_LONG_TASK_LOGS_PER_WINDOW + 1);
  });
});

describe("navWatchdog 熔断", () => {
  it("同一任务内超过上限即停住并写一条 warn；下一个宏任务清零、恢复正常", () => {
    const h = harness();
    h.watchdog.attach(() => SNAPSHOT);
    for (let i = 0; i < NAV_WATCHDOG_BURST_LIMIT; i += 1) {
      expect(h.watchdog.guard(NAV_WATCHDOG_POINT.SCROLL_TO)).toBe(true);
    }
    expect(h.watchdog.guard(NAV_WATCHDOG_POINT.SCROLL_TO)).toBe(false);
    expect(h.watchdog.guard(NAV_WATCHDOG_POINT.SCROLL_TO)).toBe(false);
    expect(h.warns).toHaveLength(1);
    expect(h.warns[0][0]).toBe("[qnav-watchdog] fuse");
    expect(h.warns[0][1]).toMatchObject({
      point: NAV_WATCHDOG_POINT.SCROLL_TO,
      burst: NAV_WATCHDOG_BURST_LIMIT + 1,
      navs: [SNAPSHOT],
      stack: "at scrollTo | at reveal",
    });
    // 本任务里另一个触发点也停住，各写各的一条。
    expect(h.watchdog.guard(NAV_WATCHDOG_POINT.REVEAL)).toBe(false);
    expect(h.warns.map(([, detail]) => detail.point)).toEqual([
      NAV_WATCHDOG_POINT.SCROLL_TO,
      NAV_WATCHDOG_POINT.REVEAL,
    ]);
    h.nextTask();
    expect(h.watchdog.guard(NAV_WATCHDOG_POINT.SCROLL_TO)).toBe(true);
  });

  it("同一触发点每个窗口最多写 3 条 warn", () => {
    const h = harness();
    for (let round = 0; round < NAV_WATCHDOG_FUSE_LOGS_PER_WINDOW + 2; round += 1) {
      for (let i = 0; i <= NAV_WATCHDOG_BURST_LIMIT; i += 1) {
        h.watchdog.guard(NAV_WATCHDOG_POINT.SET_STORED);
      }
      h.nextTask();
    }
    expect(h.warns).toHaveLength(NAV_WATCHDOG_FUSE_LOGS_PER_WINDOW);
  });

  it("清零用的定时器丢了（测试切回真实计时器会丢弃挂起的假计时器）：超过兜底时长也清零", () => {
    const h = harness();
    for (let i = 0; i <= NAV_WATCHDOG_BURST_LIMIT; i += 1) {
      h.watchdog.guard(NAV_WATCHDOG_POINT.REVEAL);
    }
    expect(h.watchdog.guard(NAV_WATCHDOG_POINT.REVEAL)).toBe(false);
    h.advance(NAV_WATCHDOG_BURST_STALE_MS);
    expect(h.watchdog.guard(NAV_WATCHDOG_POINT.REVEAL)).toBe(true);
  });
});

describe("navWatchdog 心跳", () => {
  it("第一个导航挂载时启动、最后一个卸载时停掉；心跳带采样帧数与长任务累计", () => {
    const h = harness();
    const detachA = h.watchdog.attach(() => SNAPSHOT);
    const detachB = h.watchdog.attach(() => ({ ...SNAPSHOT, activeIdx: 3 }));
    expect(h.pending().repeats).toBe(1);
    expect(h.observing()).toBe(true);

    h.longTask(120);
    h.beat();
    h.frame();
    h.frame();
    h.frame();
    h.nextTask();
    expect(h.traces).toHaveLength(1);
    expect(h.traces[0][0]).toBe("[qnav-watchdog] alive");
    expect(h.traces[0][1]).toMatchObject({ frames: 3, longTasks: 1, longTaskMs: 120 });
    expect(h.pending().frames).toBe(0);

    detachA();
    expect(h.pending().repeats).toBe(1);
    h.beat();
    detachB();
    expect(h.pending()).toEqual({ timeouts: 0, repeats: 0, frames: 0 });
    expect(h.observing()).toBe(false);
    detachB();
    expect(h.pending().repeats).toBe(0);
  });

  it("渲染被挂起（采样期没有一帧）：帧数记 0，心跳照常写；没有 rAF 的环境记 null", () => {
    const h = harness();
    h.watchdog.attach(() => SNAPSHOT);
    h.beat();
    h.nextTask();
    expect(h.traces[0][1]).toMatchObject({ frames: 0 });

    const noFrames = harness({ frames: false });
    noFrames.watchdog.attach(() => SNAPSHOT);
    noFrames.beat();
    noFrames.nextTask();
    expect(noFrames.traces[0][1]).toMatchObject({ frames: null });
  });

  it.each([
    ["hidden", HIDDEN_ENV],
    ["visible", VISIBLE_ENV],
  ])("alive 与 longtask 都带页面可见性与焦点（%s）", (_label, env) => {
    const h = harness({ env });
    h.watchdog.attach(() => SNAPSHOT);
    h.beat();
    h.nextTask();
    h.longTask(NAV_WATCHDOG_LONG_TASK_MS + 1);
    expect(h.traces.map(([message]) => message)).toEqual([
      "[qnav-watchdog] alive",
      "[qnav-watchdog] longtask",
    ]);
    for (const [, detail] of h.traces) {
      expect(detail).toMatchObject({
        docVisibility: env.docVisibility,
        focused: env.focused,
      });
    }
  });

  it("useNavWatchdog：挂载期间只有一个心跳定时器，卸载后不留定时器", () => {
    vi.useFakeTimers();
    const navRef = { current: null };
    const state = { activeIdx: 0, questions: 1, rows: 1, start: 0, end: 1 };
    const first = renderHook(() => useNavWatchdog(navRef, state));
    const second = renderHook(() => useNavWatchdog(navRef, state));
    expect(vi.getTimerCount()).toBe(1);
    // 心跳间隔到了才开始采样：采样期另有一个定时器，结束后即清掉。
    vi.advanceTimersByTime(NAV_WATCHDOG_HEARTBEAT_MS);
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2);
    first.unmount();
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);
    vi.advanceTimersByTime(NAV_WATCHDOG_FRAME_PROBE_MS);
    expect(vi.getTimerCount()).toBe(1);
    second.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
