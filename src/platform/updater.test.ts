/**
 * 更新插件 `check()` 的唯一封装总要带上更新通道：清单地址是 `…/manifest/{{target}}/…`，
 * 漏传时插件填默认的系统名（`windows`），更新服务器认不出来（DAB 返回 422）。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const checkMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/plugin-updater", () => ({ check: checkMock }));
vi.mock("./invoke", () => ({ isTauriRuntime: () => true }));

import { checkForAppUpdate } from "./updater";

const SRC_ROOT = join(process.cwd(), "src");
const UPDATER_MODULE = "platform/updater.ts";
const SOURCE_FILE = /\.(ts|tsx)$/;
const TEST_FILE = /\.test\.(ts|tsx)$/;
const PLUGIN_VALUE_IMPORT = /import\s+(?!type\b)[^;]*from\s+["']@tauri-apps\/plugin-updater["']/;
const BARE_CHECK_CALL = /checkForAppUpdate\(\s*\)/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name) ? [path] : [];
  });
}

function relativeToSrc(path: string): string {
  return relative(SRC_ROOT, path).split(sep).join("/");
}

beforeEach(() => {
  checkMock.mockReset().mockResolvedValue(null);
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_STABLEDGE_UPDATER_ENABLED", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("checkForAppUpdate", () => {
  it("把更新通道作为 target 交给更新插件", async () => {
    await checkForAppUpdate("windows-10");

    expect(checkMock).toHaveBeenCalledWith(
      expect.objectContaining({ target: "windows-10", allowDowngrades: false }),
    );
  });

  it("options 里夹带的 target 盖不掉调用方给的通道", async () => {
    const smuggled = { target: "windows-11" } as unknown as Parameters<typeof checkForAppUpdate>[1];

    await checkForAppUpdate("windows-10", smuggled);

    expect(checkMock.mock.calls[0]?.[0]).toMatchObject({ target: "windows-10" });
  });

  it("清单里没有本平台时：Me 当作没有更新，团队版照旧报错", async () => {
    const missing = "the platform `linux-rpm` was not found in the response `platforms` object";
    checkMock.mockRejectedValue(missing);

    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
    vi.resetModules();
    const me = await import("./updater");
    await expect(me.checkForAppUpdate("linux-rpm")).resolves.toBeNull();
    await expect(me.checkForAppUpdate("linux-deb")).rejects.toBe(missing);

    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "");
    vi.resetModules();
    const team = await import("./updater");
    await expect(team.checkForAppUpdate("linux-rpm")).rejects.toBe(missing);
  });

  it("更新通道没开时不调用插件", async () => {
    vi.stubEnv("VITE_STABLEDGE_UPDATER_ENABLED", "0");

    await expect(checkForAppUpdate("windows-11")).resolves.toBeNull();
    expect(checkMock).not.toHaveBeenCalled();
  });
});

describe("check() 只有一个入口", () => {
  const files = sourceFiles(SRC_ROOT);

  it("只有 platform/updater.ts 从更新插件导入运行时函数", () => {
    const importers = files
      .filter((path) => PLUGIN_VALUE_IMPORT.test(readFileSync(path, "utf8")))
      .map(relativeToSrc);
    expect(importers).toEqual([UPDATER_MODULE]);
  });

  it("没有不带通道的 checkForAppUpdate() 调用", () => {
    const bare = files
      .filter((path) => BARE_CHECK_CALL.test(readFileSync(path, "utf8")))
      .map(relativeToSrc);
    expect(bare).toEqual([]);
  });
});
