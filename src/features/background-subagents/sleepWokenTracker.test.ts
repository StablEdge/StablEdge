import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useBackgroundSubagentStore,
  type BackgroundWorkerSummary,
} from "./backgroundSubagentStore";
import { noteWokenSleeps } from "./sleepWokenTracker";
import { SLEEP_JOB_KIND, TERMINAL_JOB_KIND } from "./terminalBackground";

const THREAD = "thread-1";
const WAKE_AT = 1_800_000_000_000;

function job(workerId: string, kind: string = SLEEP_JOB_KIND): BackgroundWorkerSummary {
  return {
    worker_id: workerId,
    kind,
    shell_id: String(WAKE_AT),
    name: kind,
    title: "原因",
    status: "running",
    started_at_ms: 0,
  };
}

const snapshot = (running: BackgroundWorkerSummary[]) => ({ running, undelivered: 0 });

describe("noteWokenSleeps", () => {
  it("过了唤醒时刻才消失的 sleep 记为已唤醒；没有新增时原样返回同一对象", () => {
    const empty = {};
    expect(noteWokenSleeps(empty, THREAD, [job("a")], [], WAKE_AT)).toEqual({ [THREAD]: ["a"] });
    expect(noteWokenSleeps(empty, THREAD, [job("a")], [job("a")], WAKE_AT)).toBe(empty);
  });

  it("唤醒时刻之前消失（点了 ✕）不记；非 sleep 任务不记", () => {
    expect(noteWokenSleeps({}, THREAD, [job("a")], [], WAKE_AT - 1)).toEqual({});
    expect(noteWokenSleeps({}, THREAD, [job("t", TERMINAL_JOB_KIND)], [], WAKE_AT)).toEqual({});
  });
});

describe("backgroundSubagentStore 的 polled / woken", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useBackgroundSubagentStore.setState({ byThread: {}, polled: {}, woken: {} });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("过点后从快照里消失：记进 woken", () => {
    const store = useBackgroundSubagentStore.getState();
    vi.setSystemTime(WAKE_AT - 1000);
    store.setThread(THREAD, snapshot([job("a")]));
    vi.setSystemTime(WAKE_AT + 1000);
    store.setThread(THREAD, snapshot([]));
    expect(useBackgroundSubagentStore.getState().woken[THREAD]).toEqual(["a"]);
  });

  it("点 ✕ 提前消失：不记", () => {
    const store = useBackgroundSubagentStore.getState();
    vi.setSystemTime(WAKE_AT - 5000);
    store.setThread(THREAD, snapshot([job("a")]));
    store.setThread(THREAD, snapshot([]));
    expect(useBackgroundSubagentStore.getState().woken[THREAD]).toBeUndefined();
  });

  it("clearThread 后 polled 仍保留，名单里过点的 sleep 也记进 woken", () => {
    const store = useBackgroundSubagentStore.getState();
    vi.setSystemTime(WAKE_AT - 1000);
    store.setThread(THREAD, snapshot([job("a")]));
    vi.setSystemTime(WAKE_AT);
    store.clearThread(THREAD);
    const state = useBackgroundSubagentStore.getState();
    expect(state.byThread[THREAD]).toBeUndefined();
    expect(state.polled[THREAD]).toBe(true);
    expect(state.woken[THREAD]).toEqual(["a"]);
  });
});
