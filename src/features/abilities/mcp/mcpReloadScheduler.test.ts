import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCoalescedReload } from "./mcpReloadScheduler";

const DEBOUNCE_MS = 200;
const BURST = 5;

/** 每次调用返回一个由测试手动放行的 Promise，用来模拟「请求在飞」。 */
function controlledTask() {
  const releases: Array<() => void> = [];
  const task = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        releases.push(resolve);
      }),
  );
  const release = async (index: number) => {
    releases[index]();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { task, release };
}

describe("createCoalescedReload", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("去抖窗口内连续触发只跑一次，窗口从最后一次触发算起", async () => {
    const task = vi.fn(() => Promise.resolve());
    const reload = createCoalescedReload(task, DEBOUNCE_MS);
    for (let i = 0; i < BURST; i += 1) {
      reload.schedule();
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    }
    expect(task).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("空闲时 run 立即发，不等去抖", () => {
    const task = vi.fn(() => Promise.resolve());
    const reload = createCoalescedReload(task, DEBOUNCE_MS);
    void reload.run();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("飞行中再触发不并发，飞完后合并补发一次", async () => {
    const { task, release } = controlledTask();
    const reload = createCoalescedReload(task, DEBOUNCE_MS);
    const first = reload.run();
    reload.schedule();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    const explicit = reload.run();
    const again = reload.run();
    expect(again).toBe(explicit);
    expect(task).toHaveBeenCalledTimes(1);

    let explicitDone = false;
    void explicit.then(() => {
      explicitDone = true;
    });
    await release(0);
    await first;
    expect(task).toHaveBeenCalledTimes(2);
    expect(explicitDone).toBe(false);
    await release(1);
    expect(explicitDone).toBe(true);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("补发飞行中再触发，排在补发之后再补一次", async () => {
    const { task, release } = controlledTask();
    const reload = createCoalescedReload(task, DEBOUNCE_MS);
    void reload.run();
    void reload.run();
    await release(0);
    expect(task).toHaveBeenCalledTimes(2);
    void reload.run();
    expect(task).toHaveBeenCalledTimes(2);
    await release(1);
    expect(task).toHaveBeenCalledTimes(3);
  });

  it("run 覆盖还没到点的去抖；cancel 清掉去抖", async () => {
    const task = vi.fn(() => Promise.resolve());
    const reload = createCoalescedReload(task, DEBOUNCE_MS);
    reload.schedule();
    await reload.run();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(task).toHaveBeenCalledTimes(1);
    reload.schedule();
    reload.cancel();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(task).toHaveBeenCalledTimes(1);
  });
});
