// @vitest-environment jsdom
/**
 * 产物卡把 `.seplugin` 当可安装产物（出「安装」按钮）只在开放插件的系统上成立。
 * 宿主平台在这里显式切换。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

import { isPluginPackage } from "./artifactRows";

beforeEach(() => {
  host.linux = false;
});

describe("isPluginPackage", () => {
  it("非 Linux：.seplugin 是可安装产物，别的文件不是", () => {
    expect(isPluginPackage("notes.seplugin")).toBe(true);
    expect(isPluginPackage("notes.zip")).toBe(false);
  });

  it("Linux 图形版也开放插件：.seplugin 同样是可安装产物", () => {
    host.linux = true;
    expect(isPluginPackage("notes.seplugin")).toBe(true);
    expect(isPluginPackage("notes.zip")).toBe(false);
  });
});
