/**
 * 锁住 macOS Info.plist 的 TCC 用途说明。
 *
 * 缺 key 时系统对 App 及其子进程（sidecar / 终端 / Agent 命令）访问桌面、文稿、下载、
 * 外接卷等位置直接返回 EPERM，不弹窗，App 也不会出现在「文件与文件夹」设置里。
 * `src-tauri/Info.plist` 仅存在于 macOS 分支，合并 domode 时不得被删或回退。
 * 见 docs/MacOS-only/macos-merge-protection-checklist.md §8。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REQUIRED_KEYS = [
  "NSAppleEventsUsageDescription",
  "NSDesktopFolderUsageDescription",
  "NSDocumentsFolderUsageDescription",
  "NSDownloadsFolderUsageDescription",
  "NSRemovableVolumesUsageDescription",
  "NSNetworkVolumesUsageDescription",
  "NSFileProviderDomainUsageDescription",
  // 语音听写：缺它时一打开麦克风 App 就被 TCC 终止（清单 §52）。
  "NSMicrophoneUsageDescription",
];

/** Hardened Runtime 下不声明就被静默拒绝的能力。 */
const REQUIRED_ENTITLEMENTS = [
  "com.apple.security.automation.apple-events",
  "com.apple.security.device.audio-input",
];

function usageDescriptions(): Map<string, string> {
  const xml = readFileSync(resolve(__dirname, "../../src-tauri/Info.plist"), "utf-8").replace(
    /<!--[\s\S]*?-->/g,
    "",
  );
  const entries = new Map<string, string>();
  for (const m of xml.matchAll(/<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g)) {
    entries.set(m[1], m[2].trim());
  }
  return entries;
}

describe("macOS Info.plist usage descriptions", () => {
  const entries = usageDescriptions();

  it.each(REQUIRED_KEYS)("declares a non-empty %s", (key) => {
    expect(entries.get(key) ?? "").not.toBe("");
  });
});

describe("macOS entitlements", () => {
  const xml = readFileSync(
    resolve(__dirname, "../../src-tauri/entitlements.plist"),
    "utf-8",
  ).replace(/<!--[\s\S]*?-->/g, "");

  it.each(REQUIRED_ENTITLEMENTS)("enables %s", (key) => {
    expect(xml).toMatch(new RegExp(`<key>${key.replace(/\./g, "\\.")}</key>\\s*<true/>`));
  });
});
