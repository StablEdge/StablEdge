/**
 * 窗口聚焦 → 全量磁盘核对的节流（0.4.5 止血 b）：间隔内多次聚焦并成一次尾随核对，
 * 核对还在跑时不叠第二次；间隔内的聚焦最终一定会补核对（外部改动不会漏）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ notifyDiskChanged: vi.fn() }));

vi.mock("./diskSync", () => ({ notifyDiskChanged: mocks.notifyDiskChanged }));

import { FOCUS_DISK_SYNC_MIN_INTERVAL_MS } from "./constants";
import { requestFocusDiskSync, resetFocusDiskSyncForTest } from "./focusDiskSync";

/** 每次核对的耗时（假时钟）。 */
const CHECK_DURATION_MS = 50;
/** 来回切窗口的间隔：比节流间隔短。 */
const FOCUS_GAP_MS = FOCUS_DISK_SYNC_MIN_INTERVAL_MS / 4;
const FOCUS_EVENTS = 20;

let running = 0;
let maxRunning = 0;
let startedAt: number[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  resetFocusDiskSyncForTest();
  mocks.notifyDiskChanged.mockReset();
  running = 0;
  maxRunning = 0;
  startedAt = [];
  mocks.notifyDiskChanged.mockImplementation(() => {
    startedAt.push(Date.now());
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        running -= 1;
        resolve();
      }, CHECK_DURATION_MS),
    );
  });
});

afterEach(() => {
  resetFocusDiskSyncForTest();
  vi.useRealTimers();
});

describe("requestFocusDiskSync", () => {
  it("第一次聚焦立即全量核对", () => {
    requestFocusDiskSync();
    expect(mocks.notifyDiskChanged).toHaveBeenCalledTimes(1);
    expect(mocks.notifyDiskChanged).toHaveBeenCalledWith(null, "focus");
  });

  it("间隔内的再次聚焦并成一次尾随核对，到间隔结束才跑", async () => {
    requestFocusDiskSync();
    await vi.advanceTimersByTimeAsync(CHECK_DURATION_MS);
    requestFocusDiskSync();
    requestFocusDiskSync();
    expect(mocks.notifyDiskChanged).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(FOCUS_DISK_SYNC_MIN_INTERVAL_MS);
    expect(mocks.notifyDiskChanged).toHaveBeenCalledTimes(2);
  });

  it("核对还在跑时不叠第二次；跑完后按间隔补一次", async () => {
    mocks.notifyDiskChanged.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => setTimeout(resolve, FOCUS_DISK_SYNC_MIN_INTERVAL_MS * 2)),
    );
    requestFocusDiskSync();
    await vi.advanceTimersByTimeAsync(FOCUS_DISK_SYNC_MIN_INTERVAL_MS + CHECK_DURATION_MS);
    requestFocusDiskSync();
    await vi.advanceTimersByTimeAsync(FOCUS_DISK_SYNC_MIN_INTERVAL_MS / 2);
    expect(mocks.notifyDiskChanged).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(FOCUS_DISK_SYNC_MIN_INTERVAL_MS);
    expect(mocks.notifyDiskChanged).toHaveBeenCalledTimes(2);
  });

  it(`${FOCUS_EVENTS} 次快速聚焦：次数按间隔封顶、从不重叠、最后一次聚焦后仍会核对`, async () => {
    let lastFocusAt = 0;
    for (let i = 0; i < FOCUS_EVENTS; i += 1) {
      lastFocusAt = Date.now();
      requestFocusDiskSync();
      await vi.advanceTimersByTimeAsync(FOCUS_GAP_MS);
    }
    await vi.advanceTimersByTimeAsync(FOCUS_DISK_SYNC_MIN_INTERVAL_MS * 2);
    const span = FOCUS_EVENTS * FOCUS_GAP_MS;
    const bound = Math.ceil(span / FOCUS_DISK_SYNC_MIN_INTERVAL_MS) + 1;
    expect(startedAt.length).toBeLessThanOrEqual(bound);
    expect(maxRunning).toBe(1);
    // 相邻两次核对的开始至少隔一个间隔。
    const gaps = startedAt.slice(1).map((at, i) => at - (startedAt[i] ?? 0));
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(FOCUS_DISK_SYNC_MIN_INTERVAL_MS);
    // 最后一次聚焦之后仍有一次核对开始（尾随），外部改动不会漏。
    expect(startedAt[startedAt.length - 1] ?? -1).toBeGreaterThanOrEqual(lastFocusAt);
  });
});
