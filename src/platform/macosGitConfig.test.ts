/**
 * 锁住 macOS 包内 git 的凭据配置：内置便携 git（Apple Git）读的系统配置 /etc/gitconfig 在用户机上
 * 通常不存在，没有 credential helper；宿主的 git 调用带 GIT_TERMINAL_PROMPT=0，HTTP 仓库的
 * fetch / push 就认证失败（钥匙串里有凭据也用不上）。宿主启动时经 GIT_CONFIG_SYSTEM 指向随包的
 * resources/git-macos/gitconfig（src-tauri/src/macos_git_config.rs）。
 * 见 docs/MacOS-only/macos-merge-protection-checklist.md §16。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const TAURI_DIR = resolve(__dirname, "../../src-tauri");

describe("macOS bundled git config", () => {
  it("maps resources/git-macos/ into the .app", () => {
    const conf = JSON.parse(readFileSync(resolve(TAURI_DIR, "tauri.macos.conf.json"), "utf-8"));
    expect(conf.bundle.resources["resources/git-macos/"]).toBe("git-macos/");
  });

  it("enables the keychain credential helper and keeps system configs", () => {
    const text = readFileSync(resolve(TAURI_DIR, "resources/git-macos/gitconfig"), "utf-8");
    expect(text).toMatch(/^\s*helper = osxkeychain$/m);
    expect(text).toMatch(/^\s*path = \/etc\/gitconfig$/m);
  });

  it("is installed by the host before Tauri starts", () => {
    // 0.4.5 起启动序列在 app_lifecycle::boot()；lib.rs 先 boot() 再 generate_context!()。
    const boot = readFileSync(resolve(TAURI_DIR, "src/app_lifecycle/mod.rs"), "utf-8");
    expect(boot).toMatch(/fn boot\(\)[\s\S]*crate::macos_git_config::install\(\)/);
    const lib = readFileSync(resolve(TAURI_DIR, "src/lib.rs"), "utf-8");
    const bootCall = lib.indexOf("app_lifecycle::boot()");
    expect(bootCall).toBeGreaterThan(-1);
    expect(bootCall).toBeLessThan(lib.indexOf("tauri::generate_context!()"));
  });
});
