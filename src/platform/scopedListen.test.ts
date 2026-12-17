import { describe, expect, it, vi } from "vitest";

vi.mock("./log", () => ({ logger: { warn: vi.fn() } }));

import { logger } from "./log";
import { scopedListen } from "./scopedListen";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("scopedListen", () => {
  it("unlistens immediately when disposed after subscribing", async () => {
    const off = vi.fn();
    const dispose = scopedListen(() => Promise.resolve(off), "test");
    await Promise.resolve();
    await Promise.resolve();
    dispose();
    expect(off).toHaveBeenCalledTimes(1);
  });

  it("unlistens once the subscription lands when disposed early", async () => {
    const off = vi.fn();
    const pending = deferred<() => void>();
    const dispose = scopedListen(() => pending.promise, "test");
    dispose();
    expect(off).not.toHaveBeenCalled();
    pending.resolve(off);
    await pending.promise;
    await Promise.resolve();
    expect(off).toHaveBeenCalledTimes(1);
  });

  it("logs subscribe failures instead of leaving an unhandled rejection", async () => {
    const pending = deferred<() => void>();
    scopedListen(() => pending.promise, "boom");
    pending.reject(new Error("denied"));
    await pending.promise.catch(() => undefined);
    await Promise.resolve();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });
});
