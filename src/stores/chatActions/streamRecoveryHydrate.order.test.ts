/**
 * 接回在途流后的补水合（Q-286 1c）：正在看的对话排前面，同时最多
 * `RECOVERED_HYDRATE_CONCURRENCY` 条；换号后排在后面的不再读。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAccountScopeToken,
  installAccountScopeToken,
  resetAccountScopeForTest,
} from "../../platform/accountScope";
import type { ChatState } from "../chatState";
import {
  resetWatchedThreadsForTest,
  watchThreadOnScreen,
} from "../streamHandlers/streamFlushWindow";
import {
  hydrateRecoveredThreads,
  RECOVERED_HYDRATE_CONCURRENCY,
  visibleThreadsFirst,
} from "./streamRecoveryHydrate";
import type { ChatGet, ChatSet } from "./actionTypes";

function viewOf(activeThreadId: string | null, groupActive: string[] = []): ChatState {
  return {
    activeThreadId,
    chatGroups: groupActive.map((activeId) => ({ activeId })),
    errorNoticeByThread: {},
  } as unknown as ChatState;
}

/** 每次调用挂起，由测试手动放行；记录开始顺序和同时在跑的峰值。 */
function controlledHydrate() {
  const started: string[] = [];
  const pending = new Map<string, () => void>();
  let running = 0;
  let peak = 0;
  const ensureThreadHydrated = vi.fn(
    (threadId: string) =>
      new Promise<void>((resolve) => {
        started.push(threadId);
        running += 1;
        peak = Math.max(peak, running);
        pending.set(threadId, () => {
          running -= 1;
          pending.delete(threadId);
          resolve();
        });
      }),
  );
  return {
    started,
    ensureThreadHydrated,
    peak: () => peak,
    release: async (threadId: string) => {
      pending.get(threadId)?.();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

beforeEach(() => {
  resetAccountScopeForTest();
  installAccountScopeToken({
    authTenantId: "tenant-a",
    principalKey: "p2_test",
    storageTenantKey: "tenant-a",
    storageUserKey: "p2_test",
    generation: 1,
  });
});

afterEach(() => {
  resetWatchedThreadsForTest();
  resetAccountScopeForTest();
});

describe("visibleThreadsFirst", () => {
  it("当前对话、分栏当前标签、被单独看着的线程排前，组内保持原顺序", () => {
    const release = watchThreadOnScreen("t5");
    const items = ["t1", "t2", "t3", "t4", "t5"].map((thread_id) => ({ thread_id }));
    const ordered = visibleThreadsFirst(items, viewOf("t3", ["t4"]));
    expect(ordered.map((item) => item.thread_id)).toEqual(["t3", "t4", "t5", "t1", "t2"]);
    release();
  });

  it("都看不见时原样返回", () => {
    const items = [{ thread_id: "a" }, { thread_id: "b" }];
    expect(visibleThreadsFirst(items, viewOf(null))).toEqual(items);
  });
});

describe("hydrateRecoveredThreads", () => {
  it("可见的先读，同时最多两条，全部读完才结束", async () => {
    const host = controlledHydrate();
    const view = viewOf("t4");
    const get = (() => ({ ...view, ensureThreadHydrated: host.ensureThreadHydrated })) as ChatGet;
    const set = vi.fn() as unknown as ChatSet;
    let finished = false;

    const done = hydrateRecoveredThreads(["t1", "t2", "t3", "t4", "t1"], set, get).then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(host.started).toEqual(["t4", "t1"]);

    await host.release("t4");
    expect(host.started).toEqual(["t4", "t1", "t2"]);
    await host.release("t1");
    await host.release("t2");
    expect(finished).toBe(false);
    await host.release("t3");
    await done;

    expect(host.started).toEqual(["t4", "t1", "t2", "t3"]);
    expect(host.peak()).toBe(RECOVERED_HYDRATE_CONCURRENCY);
  });

  it("换号后排在后面的不再读", async () => {
    const host = controlledHydrate();
    const view = viewOf(null);
    const get = (() => ({ ...view, ensureThreadHydrated: host.ensureThreadHydrated })) as ChatGet;
    const set = vi.fn() as unknown as ChatSet;

    const done = hydrateRecoveredThreads(["a", "b", "c", "d"], set, get);
    await Promise.resolve();
    expect(host.started).toEqual(["a", "b"]);

    clearAccountScopeToken();
    await host.release("a");
    await host.release("b");
    await done;
    expect(host.started).toEqual(["a", "b"]);
    expect(set).not.toHaveBeenCalled();
  });
});
