/**
 * 本系统开不开放插件（`hostPlugins.ts`）：图形版在所有系统上都开放，Linux 也一样（用户 11-23 15:5x 更正）。
 * 宿主平台和构建开关在这里都显式给，不读跑测试时的环境。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("./hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

import { hostHasPlugins, pluginsPreviewBuilt } from "./hostPlugins";

beforeEach(() => {
  host.linux = false;
});

describe("hostHasPlugins", () => {
  it("显式传平台：Linux 图形版和其它系统都开放", () => {
    expect(hostHasPlugins(true, false)).toBe(true);
    expect(hostHasPlugins(false, false)).toBe(true);
  });

  it("不传平台时按本机判定", () => {
    expect(hostHasPlugins(undefined, false)).toBe(true);
    host.linux = true;
    expect(hostHasPlugins(undefined, false)).toBe(true);
  });

  it("提前开放的构建不影响结论", () => {
    expect(hostHasPlugins(true, true)).toBe(true);
    expect(hostHasPlugins(false, true)).toBe(true);
  });
});

describe("pluginsPreviewBuilt", () => {
  it("只认 1：空串、0、别的写法都算没开", () => {
    expect(pluginsPreviewBuilt("1")).toBe(true);
    for (const value of ["", "0", "true", " 1"]) {
      expect(pluginsPreviewBuilt(value)).toBe(false);
    }
  });
});
