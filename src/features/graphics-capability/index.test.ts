// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphicsCapability } from "../../platform/graphicsCapability";

const mocks = vi.hoisted(() => ({
  isLinuxHost: vi.fn(() => true),
  probeGraphicsCapability: vi.fn<() => Promise<GraphicsCapability>>(),
  warn: vi.fn(),
}));
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: mocks.isLinuxHost,
}));
vi.mock("../../platform/graphicsCapability", () => ({
  probeGraphicsCapability: mocks.probeGraphicsCapability,
}));
vi.mock("../../platform/log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/log")>();
  return { ...actual, logger: { ...actual.logger, warn: mocks.warn } };
});

import { LOW_GRAPHICS_LOCK } from "../../shared/theme/constants";
import { useThemeStore } from "../../stores/themeStore";
import { installGraphicsCapability } from "./index";

function capability(lowPerformance: boolean): GraphicsCapability {
  return {
    verdict: lowPerformance ? "no_usable_gpu" : "gpu_usable",
    lowPerformance,
    reasons: [],
    gpuDriver: lowPerformance ? null : "amdgpu",
    drmDrivers: [],
    renderNodes: lowPerformance ? 0 : 1,
    cpuModel: null,
    chassisType: null,
  };
}

function lock() {
  return useThemeStore.getState().lowGraphicsLock;
}

beforeEach(() => {
  mocks.isLinuxHost.mockReset().mockReturnValue(true);
  mocks.probeGraphicsCapability.mockReset();
  mocks.warn.mockReset();
  useThemeStore.getState()._setLowGraphicsLock(LOW_GRAPHICS_LOCK.NONE);
});

describe("installGraphicsCapability", () => {
  it("非 Linux 不发 IPC，也不动锁定状态", async () => {
    mocks.isLinuxHost.mockReturnValue(false);
    await installGraphicsCapability();
    expect(mocks.probeGraphicsCapability).not.toHaveBeenCalled();
    expect(lock()).toBe(LOW_GRAPHICS_LOCK.NONE);
  });

  it("调用后同步进入待定，结论回来前就按低图形处理", async () => {
    let resolve: (value: GraphicsCapability) => void = () => {};
    mocks.probeGraphicsCapability.mockReturnValue(
      new Promise<GraphicsCapability>((r) => {
        resolve = r;
      }),
    );
    const done = installGraphicsCapability();
    expect(lock()).toBe(LOW_GRAPHICS_LOCK.PENDING);
    resolve(capability(false));
    await done;
    expect(lock()).toBe(LOW_GRAPHICS_LOCK.NONE);
  });

  it("判为低性能时锁定", async () => {
    mocks.probeGraphicsCapability.mockResolvedValue(capability(true));
    await installGraphicsCapability();
    expect(mocks.probeGraphicsCapability).toHaveBeenCalledTimes(1);
    expect(lock()).toBe(LOW_GRAPHICS_LOCK.LOCKED);
  });

  it("显卡可用时解除待定、不锁定", async () => {
    mocks.probeGraphicsCapability.mockResolvedValue(capability(false));
    await installGraphicsCapability();
    expect(lock()).toBe(LOW_GRAPHICS_LOCK.NONE);
  });

  it("IPC 失败时记 warn 并按不锁定处理", async () => {
    mocks.probeGraphicsCapability.mockRejectedValue(new Error("ipc down"));
    await installGraphicsCapability();
    expect(lock()).toBe(LOW_GRAPHICS_LOCK.NONE);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });

  it("IPC 同步抛错时同样按不锁定处理", async () => {
    mocks.probeGraphicsCapability.mockImplementation(() => {
      throw new Error("not in tauri");
    });
    await expect(installGraphicsCapability()).resolves.toBeUndefined();
    expect(lock()).toBe(LOW_GRAPHICS_LOCK.NONE);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });
});
