/**
 * Linux 上换说法的文案键（`linuxTextKeys.ts`）：只有 Linux 换键，表外的键原样返回。另外钉住：
 * - 表里每条的原键和 Linux 键在 zh-CN / en-US 的同一命名空间里都有字；
 * - Linux 键的话不再提 Windows 才有的东西（资源管理器、Program Files、PowerShell…）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import enChat from "../i18n/locales/en-US/chat.json";
import enCommon from "../i18n/locales/en-US/common.json";
import enSettings from "../i18n/locales/en-US/settings.json";
import enShell from "../i18n/locales/en-US/shell.json";
import enWorkspace from "../i18n/locales/en-US/workspace.json";
import zhChat from "../i18n/locales/zh-CN/chat.json";
import zhCommon from "../i18n/locales/zh-CN/common.json";
import zhSettings from "../i18n/locales/zh-CN/settings.json";
import zhShell from "../i18n/locales/zh-CN/shell.json";
import zhWorkspace from "../i18n/locales/zh-CN/workspace.json";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("./hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

import { LINUX_TEXT_KEY_TABLE, hostTextKey } from "./linuxTextKeys";

const BUNDLES: Record<string, { zh: unknown; en: unknown }> = {
  chat: { zh: zhChat, en: enChat },
  common: { zh: zhCommon, en: enCommon },
  settings: { zh: zhSettings, en: enSettings },
  shell: { zh: zhShell, en: enShell },
  workspace: { zh: zhWorkspace, en: enWorkspace },
};
const WINDOWS_ONLY_WORDS = [
  "资源管理器",
  "File Explorer",
  "Program Files",
  "PowerShell",
  "CMD",
  "Alt+F4",
  "收到任务栏",
  "to the taskbar",
];

const text = (bundle: unknown, key: string) => (bundle as Record<string, string>)[key];

beforeEach(() => {
  host.linux = false;
});

describe("hostTextKey", () => {
  it("显式传平台：Linux 换成表里的键，其它系统用原键", () => {
    expect(hostTextKey("tool.openFolder", false)).toBe("tool.openFolder");
    expect(hostTextKey("tool.openFolder", true)).toBe("tool.openFolderLinux");
  });

  it("不传平台时按本机判定", () => {
    expect(hostTextKey("files.menu.reveal")).toBe("files.menu.reveal");
    host.linux = true;
    expect(hostTextKey("files.menu.reveal")).toBe("files.menu.revealLinux");
  });

  it("专注弹窗的空列表提示在 Linux 上不再换键（Linux 也能盯屏幕和窗口了，盯不了时另有原因说明）", () => {
    expect(hostTextKey("focus.picker.empty", true)).toBe("focus.picker.empty");
  });

  it("全局工作目录的要求在 Linux 上换成不提盘符的那句", () => {
    expect(hostTextKey("globalFolder.emptyHint", false)).toBe("globalFolder.emptyHint");
    expect(hostTextKey("globalFolder.emptyHint", true)).toBe("globalFolder.emptyHintLinux");
    expect(text(zhShell, "globalFolder.emptyHintLinux")).not.toContain("磁盘");
    expect(text(enShell, "globalFolder.emptyHintLinux")).not.toContain("drive");
  });

  it("全局工作目录的报错「系统根目录」在 Linux 上换成不提盘符的那句", () => {
    expect(hostTextKey("globalFolder.errors.systemRoot", false)).toBe(
      "globalFolder.errors.systemRoot",
    );
    expect(hostTextKey("globalFolder.errors.systemRoot", true)).toBe(
      "globalFolder.errors.systemRootLinux",
    );
    expect(text(zhShell, "globalFolder.errors.systemRootLinux")).not.toContain("磁盘");
    expect(text(enShell, "globalFolder.errors.systemRootLinux")).not.toContain("drive");
  });

  it("表外的键在 Linux 上也原样返回", () => {
    expect(hostTextKey("openWith.error.CLOUD_OPEN_FAILED", true)).toBe(
      "openWith.error.CLOUD_OPEN_FAILED",
    );
  });
});

describe("表里的文案", () => {
  it.each(LINUX_TEXT_KEY_TABLE)("$ns:$key 和 $linuxKey 中英都有字", ({ ns, key, linuxKey }) => {
    const bundle = BUNDLES[ns];
    for (const lang of [bundle.zh, bundle.en]) {
      expect(text(lang, key)).toBeTruthy();
      expect(text(lang, linuxKey)).toBeTruthy();
    }
  });

  it.each(LINUX_TEXT_KEY_TABLE)("$linuxKey 不提 Windows 才有的东西", ({ ns, linuxKey }) => {
    const bundle = BUNDLES[ns];
    for (const lang of [bundle.zh, bundle.en]) {
      for (const word of WINDOWS_ONLY_WORDS) expect(text(lang, linuxKey)).not.toContain(word);
    }
  });
});
