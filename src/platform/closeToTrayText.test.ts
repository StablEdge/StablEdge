/**
 * 「关闭主窗口时收起窗口」这一项用哪几个文案键（`closeToTrayText.ts`）：只有 Linux 换一套。
 * 宿主平台在这里显式切换。另外钉住两件事：
 * - 原来几个键的中英原文一个字不变（Windows、macOS 上显示的就是它们）；
 * - Linux 的几个键中英都有字，说的是有没有托盘都对的话（不提「右下角」）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import enSettings from "../i18n/locales/en-US/settings.json";
import enShell from "../i18n/locales/en-US/shell.json";
import zhSettings from "../i18n/locales/zh-CN/settings.json";
import zhShell from "../i18n/locales/zh-CN/shell.json";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("./hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

import { closeToTrayTextKeys } from "./closeToTrayText";

const DEFAULT_KEYS = {
  settingsOption: "system.closeBehavior.option.tray",
  settingsDesc: null,
  dialogTitle: "closeDialog.tray.title",
  dialogDesc: null,
};
const LINUX_KEYS = {
  settingsOption: "system.closeBehavior.option.trayLinux",
  settingsDesc: "system.closeBehavior.descLinux",
  dialogTitle: "closeDialog.tray.titleLinux",
  dialogDesc: "closeDialog.tray.descLinux",
};

const text = (bundle: unknown, key: string) => (bundle as Record<string, string>)[key];

beforeEach(() => {
  host.linux = false;
});

describe("closeToTrayTextKeys", () => {
  it("显式传平台：Linux 用带 Linux 的几个键，其它用原来的几个键", () => {
    expect(closeToTrayTextKeys(false)).toEqual(DEFAULT_KEYS);
    expect(closeToTrayTextKeys(true)).toEqual(LINUX_KEYS);
  });

  it("不传平台时按本机判定", () => {
    expect(closeToTrayTextKeys()).toEqual(DEFAULT_KEYS);
    host.linux = true;
    expect(closeToTrayTextKeys()).toEqual(LINUX_KEYS);
  });
});

describe("这一项的中英文案", () => {
  it("原来的几个键原文不变；非 Linux 不挂说明（设置页 12-01 domode、弹窗 12-17 Q-615 删了那句和它的键）", () => {
    expect(text(zhSettings, DEFAULT_KEYS.settingsOption)).toBe("最小化到托盘");
    for (const bundle of [zhSettings, enSettings]) {
      expect(text(bundle, "system.closeBehavior.desc")).toBeUndefined();
    }
    expect(text(zhShell, DEFAULT_KEYS.dialogTitle)).toBe("最小化到托盘");
    for (const bundle of [zhShell, enShell]) {
      expect(text(bundle, "closeDialog.tray.desc")).toBeUndefined();
    }
    expect(text(enSettings, DEFAULT_KEYS.settingsOption)).toBe("Minimise to the notification area");
    expect(text(enShell, DEFAULT_KEYS.dialogTitle)).toBe("Minimise to the tray");
  });

  it("Linux 的三个键中英都有字，选项和按钮标题是同一句", () => {
    expect(text(zhSettings, LINUX_KEYS.settingsOption)).toBe("收起窗口，继续运行");
    expect(text(zhShell, LINUX_KEYS.dialogTitle)).toBe("收起窗口，继续运行");
    expect(text(enSettings, LINUX_KEYS.settingsOption)).toBe("Keep running in the background");
    expect(text(enShell, LINUX_KEYS.dialogTitle)).toBe("Keep running in the background");
  });

  it("Linux 的说明把有托盘和没有托盘两种情况都说到，不说托盘在哪个角", () => {
    const zh = text(zhShell, LINUX_KEYS.dialogDesc!);
    expect(zh).toContain("有托盘时");
    expect(zh).toContain("没有托盘时");
    expect(zh).not.toContain("右下角");
    const en = text(enShell, LINUX_KEYS.dialogDesc!);
    expect(en).toContain("has a tray");
    expect(en).toContain("no tray");
    expect(en).not.toContain("bottom right");
  });

  it("Linux 设置页的说明讲明没有托盘时会退出", () => {
    expect(text(zhSettings, LINUX_KEYS.settingsDesc)).toContain("没有系统托盘时");
    expect(text(zhSettings, LINUX_KEYS.settingsDesc)).toContain("直接退出程序");
    expect(text(enSettings, LINUX_KEYS.settingsDesc)).toContain("no system tray");
    expect(text(enSettings, LINUX_KEYS.settingsDesc)).toContain("quits StablEdge");
  });
});
