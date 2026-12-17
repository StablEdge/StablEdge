import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useYieldPluginWindowTopmost } from "./useYieldPluginWindowTopmost";

const LEASE = "lease-1";

const mocks = vi.hoisted(() => ({
  canYield: vi.fn(() => true),
  yieldTopmost: vi.fn<(suspend: boolean, lease: string | null) => Promise<string | null>>(),
}));

vi.mock("../../platform/pluginWindows", () => ({
  canYieldPluginWindowTopmost: mocks.canYield,
  yieldPluginWindowTopmost: mocks.yieldTopmost,
}));

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mocks.canYield.mockReset().mockReturnValue(true);
  mocks.yieldTopmost.mockReset();
});

describe("useYieldPluginWindowTopmost", () => {
  it("suspends on mount and releases the granted lease on unmount", async () => {
    mocks.yieldTopmost.mockResolvedValueOnce(LEASE).mockResolvedValueOnce(null);
    const view = renderHook(() => useYieldPluginWindowTopmost());
    expect(mocks.yieldTopmost).toHaveBeenCalledWith(true, null);
    view.unmount();
    await vi.waitFor(() => expect(mocks.yieldTopmost).toHaveBeenLastCalledWith(false, LEASE));
    expect(mocks.yieldTopmost).toHaveBeenCalledTimes(2);
  });

  it("still releases when unmounted before the lease arrives", async () => {
    const pending = deferred<string | null>();
    mocks.yieldTopmost.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(null);
    const view = renderHook(() => useYieldPluginWindowTopmost());
    view.unmount();
    expect(mocks.yieldTopmost).toHaveBeenCalledTimes(1);
    pending.resolve(LEASE);
    await vi.waitFor(() => expect(mocks.yieldTopmost).toHaveBeenLastCalledWith(false, LEASE));
  });

  it("does not release when the suspend call failed", async () => {
    mocks.yieldTopmost.mockRejectedValueOnce(new Error("denied"));
    const view = renderHook(() => useYieldPluginWindowTopmost());
    view.unmount();
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.yieldTopmost).toHaveBeenCalledTimes(1);
  });

  it("follows the active flag", async () => {
    mocks.yieldTopmost.mockResolvedValueOnce(LEASE).mockResolvedValueOnce(null);
    const view = renderHook(({ active }) => useYieldPluginWindowTopmost(active), {
      initialProps: { active: false },
    });
    expect(mocks.yieldTopmost).not.toHaveBeenCalled();
    view.rerender({ active: true });
    expect(mocks.yieldTopmost).toHaveBeenCalledWith(true, null);
    view.rerender({ active: false });
    await vi.waitFor(() => expect(mocks.yieldTopmost).toHaveBeenLastCalledWith(false, LEASE));
  });

  it("does nothing outside the main window", () => {
    mocks.canYield.mockReturnValue(false);
    const view = renderHook(() => useYieldPluginWindowTopmost());
    view.unmount();
    expect(mocks.yieldTopmost).not.toHaveBeenCalled();
  });
});
