import { afterEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));

import {
  hostProjection,
  loadProjectionSource,
  PROJECTION_SOURCE,
  setProjectionSourceForTest,
} from "./projectionSource";

describe("loadProjectionSource", () => {
  afterEach(() => {
    invokeCmd.mockReset();
    setProjectionSourceForTest(null);
  });

  it("没写过偏好时走窗口投影", async () => {
    invokeCmd.mockResolvedValue(null);
    await expect(loadProjectionSource()).resolves.toBe(PROJECTION_SOURCE.TS);
    expect(hostProjection()).toBe(false);
  });

  it("偏好写了 host 才走宿主投影", async () => {
    invokeCmd.mockResolvedValue("host");
    await expect(loadProjectionSource()).resolves.toBe(PROJECTION_SOURCE.HOST);
    expect(hostProjection()).toBe(true);
  });

  it("读偏好失败按窗口投影", async () => {
    invokeCmd.mockRejectedValue(new Error("boom"));
    await expect(loadProjectionSource()).resolves.toBe(PROJECTION_SOURCE.TS);
  });
});
