import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hardenUnlisten } from "./listen";

vi.mock("./log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe("hardenUnlisten", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("前端登记未落地时延后重试，直到真正注销", async () => {
    let registered = false;
    const backendUnlisten = vi.fn();
    const raw = vi.fn(async () => {
      if (!registered)
        throw new TypeError("Cannot read properties of undefined (reading 'handlerId')");
      backendUnlisten();
    });

    hardenUnlisten(raw)();
    await vi.advanceTimersByTimeAsync(40);
    expect(backendUnlisten).not.toHaveBeenCalled();

    registered = true;
    await vi.advanceTimersByTimeAsync(40);
    expect(backendUnlisten).toHaveBeenCalledTimes(1);
  });

  it("重复调用只注销一次，首次调用同步执行", () => {
    const raw = vi.fn(async () => {});
    const unlisten = hardenUnlisten(raw);
    unlisten();
    unlisten();
    expect(raw).toHaveBeenCalledTimes(1);
  });

  it("非 TypeError 不重试", async () => {
    const raw = vi.fn(async () => {
      throw new Error("ipc down");
    });
    hardenUnlisten(raw)();
    await vi.advanceTimersByTimeAsync(2000);
    expect(raw).toHaveBeenCalledTimes(1);
  });
});
