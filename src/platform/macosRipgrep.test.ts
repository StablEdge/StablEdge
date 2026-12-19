/**
 * 锁住 macOS 包内的 ripgrep：`resources/ripgrep/` 只有 Windows 的 rg.exe，mac 必须剔除它并换上
 * `resources/ripgrep-macos/rg`。漏了这层映射，宿主找不到 `ripgrep/rg` 就退到 PATH，而从 Finder
 * 启动的 App 的 PATH 里没有 rg——文件内容检索与 Agent 搜索在用户机上全部失败（开发机装了
 * Homebrew rg，所以一直没发现）。见 docs/MacOS-only/macos-merge-protection-checklist.md §14。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const TAURI_DIR = resolve(__dirname, "../../src-tauri");

/** Mach-O 通用二进制（FAT）与 64 位单架构的魔数，按文件开头 4 字节读。 */
const MACHO_MAGICS = ["cafebabe", "cffaedfe", "feedfacf"];

describe("macOS bundled ripgrep", () => {
  const conf = JSON.parse(readFileSync(resolve(TAURI_DIR, "tauri.macos.conf.json"), "utf-8"));
  const resources: Record<string, string | null> = conf.bundle.resources;

  it("drops the Windows rg.exe directory and maps the macOS one onto ripgrep/", () => {
    expect(resources["resources/ripgrep/"]).toBeNull();
    expect(resources["resources/ripgrep-macos/"]).toBe("ripgrep/");
  });

  it("ships a Mach-O rg", () => {
    const head = readFileSync(resolve(TAURI_DIR, "resources/ripgrep-macos/rg")).subarray(0, 4);
    expect(MACHO_MAGICS).toContain(head.toString("hex"));
  });
});
