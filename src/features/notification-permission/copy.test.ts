import { describe, expect, it } from "vitest";

import settingsEn from "../../i18n/locales/en-US/settings.json";
import settingsZh from "../../i18n/locales/zh-CN/settings.json";
import { notificationPermissionCopy } from "./copy";

const ALL_STATES = ["not_determined", "denied", "authorized", "unsupported", null] as const;

describe("notificationPermissionCopy", () => {
  it("offers the system prompt only while it can still appear", () => {
    expect(notificationPermissionCopy("not_determined").action).toBe("request");
  });

  it("routes a denied user to System Settings, because the prompt never returns", () => {
    expect(notificationPermissionCopy("denied").action).toBe("openSettings");
  });

  it("asks for nothing once permission is granted", () => {
    expect(notificationPermissionCopy("authorized").action).toBeNull();
  });

  it("still offers System Settings where no app-level permission exists", () => {
    expect(notificationPermissionCopy("unsupported").action).toBe("openSettings");
  });

  it("offers no action until the lookup resolves", () => {
    expect(notificationPermissionCopy(null).action).toBeNull();
  });

  it("keeps every branch on a distinct pair of strings", () => {
    const states = ["not_determined", "denied", "authorized", "unsupported", null] as const;
    const copies = states.map((state) => notificationPermissionCopy(state));
    expect(new Set(copies.map((copy) => copy.statusKey)).size).toBe(states.length);
    expect(new Set(copies.map((copy) => copy.hintKey)).size).toBe(states.length);
  });

  it("keys every string under the shared settings namespace prefix", () => {
    for (const state of ALL_STATES) {
      const copy = notificationPermissionCopy(state);
      expect(copy.statusKey.startsWith("system.notification.")).toBe(true);
      expect(copy.hintKey.startsWith("system.notification.")).toBe(true);
    }
  });

  // 漏一条文案不会让编译失败，界面会直接把 key 当文本显示出来，所以在这里挡住。
  it.each([
    ["zh-CN", settingsZh as Record<string, string>],
    ["en-US", settingsEn as Record<string, string>],
  ])("resolves against the %s settings bundle", (_locale, bundle) => {
    for (const state of ALL_STATES) {
      const copy = notificationPermissionCopy(state);
      expect(bundle[copy.statusKey]).toBeTruthy();
      expect(bundle[copy.hintKey]).toBeTruthy();
    }
  });
});
