import { describe, expect, it } from "vitest";
import { GIT_REFRESH_MAX_PARALLEL } from "./gitRefreshConstants";
import { refreshEach } from "./gitRefreshLimit";

function deferredRefresh() {
  let inFlight = 0;
  let peak = 0;
  const started: string[] = [];
  const pending: Array<() => void> = [];
  const refresh = (root: string) =>
    new Promise<void>((resolve) => {
      started.push(root);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      pending.push(() => {
        inFlight -= 1;
        resolve();
      });
    });
  const releaseAll = async () => {
    while (pending.length > 0) {
      pending.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  return { refresh, started, pending, releaseAll, peak: () => peak };
}

describe("refreshEach", () => {
  it("64 个子仓库同时最多 4 个在途，且每个都刷到", async () => {
    const roots = Array.from({ length: 64 }, (_, i) => `D:\\ws\\repo${i}`);
    const probe = deferredRefresh();
    const done = refreshEach(roots, probe.refresh);
    await Promise.resolve();
    expect(probe.started).toHaveLength(GIT_REFRESH_MAX_PARALLEL);
    await probe.releaseAll();
    await done;
    expect(probe.peak()).toBe(GIT_REFRESH_MAX_PARALLEL);
    expect(probe.started).toEqual(roots);
  });

  it("根少于上限时全部立即开始", async () => {
    const probe = deferredRefresh();
    const done = refreshEach(["a", "b"], probe.refresh);
    await Promise.resolve();
    expect(probe.started).toEqual(["a", "b"]);
    await probe.releaseAll();
    await done;
  });

  it("空列表直接完成", async () => {
    await expect(refreshEach([], async () => undefined)).resolves.toBeUndefined();
  });
});
