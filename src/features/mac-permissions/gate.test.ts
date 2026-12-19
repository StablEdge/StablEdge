import { describe, expect, it } from "vitest";

import type { SystemPrivacyStatus } from "../../platform/systemPrivacy";
import {
  decideMacPermissionsPrompt,
  hasPendingMacPermission,
  type MacPermissionsGateInput,
} from "./gate";

const ALL_GRANTED: SystemPrivacyStatus = {
  accessibility: "granted",
  screen_recording: "granted",
  files: "granted",
  automation: "granted",
  full_disk_access: "not_granted",
  icloud_drive: "granted",
  // 可选的 App 自动化：未授权 / App 没开都不应触发自动弹窗。
  photos: "not_granted",
  calendar: "unknown",
  reminders: "unknown",
  contacts: "not_granted",
  notes: "unknown",
  mail: "unknown",
  finder: "not_granted",
  // 可选的麦克风（语音输入）：未授权不应触发自动弹窗。
  microphone: "not_granted",
};

const base: MacPermissionsGateInput = {
  macOS: true,
  prefsLoaded: true,
  setupCompleted: true,
  promptedVersion: "0.4.4",
  appVersion: "0.4.5",
  notification: "authorized",
  privacy: ALL_GRANTED,
  lidSettled: true,
  lidPromptDue: false,
};

describe("decideMacPermissionsPrompt", () => {
  it("never prompts on Windows", () => {
    expect(decideMacPermissionsPrompt({ ...base, macOS: false, notification: "denied" })).toBe(
      "skip",
    );
  });

  it("waits until prefs, version and status are known", () => {
    expect(decideMacPermissionsPrompt({ ...base, prefsLoaded: false })).toBe("wait");
    expect(decideMacPermissionsPrompt({ ...base, appVersion: null })).toBe("wait");
    expect(decideMacPermissionsPrompt({ ...base, privacy: null })).toBe("wait");
    expect(decideMacPermissionsPrompt({ ...base, notification: null })).toBe("wait");
  });

  it("skips before onboarding is done and once per version", () => {
    expect(decideMacPermissionsPrompt({ ...base, setupCompleted: false })).toBe("skip");
    expect(decideMacPermissionsPrompt({ ...base, promptedVersion: "0.4.5" })).toBe("skip");
  });

  it("opens after an upgrade when something is missing", () => {
    const privacy = { ...ALL_GRANTED, accessibility: "not_granted" } as const;
    expect(decideMacPermissionsPrompt({ ...base, privacy })).toBe("open");
    expect(
      decideMacPermissionsPrompt({
        ...base,
        promptedVersion: undefined,
        notification: "not_determined",
      }),
    ).toBe("open");
  });

  it("waits while the first-run usage intro owns the screen (§98)", () => {
    const privacy = { ...ALL_GRANTED, accessibility: "not_granted" } as const;
    expect(decideMacPermissionsPrompt({ ...base, privacy, introBusy: true })).toBe("wait");
    expect(
      decideMacPermissionsPrompt({
        ...base,
        lidSettled: false,
        lidPromptDue: true,
        introBusy: true,
      }),
    ).toBe("wait");
    expect(decideMacPermissionsPrompt({ ...base, privacy, introBusy: false })).toBe("open");
    // 还没走完初始化时照旧不弹，不因导览变成 wait。
    expect(decideMacPermissionsPrompt({ ...base, setupCompleted: false, introBusy: true })).toBe(
      "skip",
    );
  });

  it("only marks the version when everything required is granted", () => {
    // 完全磁盘访问是可选项，不单独触发弹窗。
    expect(decideMacPermissionsPrompt(base)).toBe("mark");
  });
});

/** 保护清单 §47：权限都齐但合盖从没设置过时，单独弹合盖那一步（用户 11-17 定方案 A）。 */
describe("decideMacPermissionsPrompt · lid step", () => {
  const lidDue = { ...base, lidSettled: false, lidPromptDue: true };

  it("opens only the lid step when everything is granted after an upgrade", () => {
    expect(decideMacPermissionsPrompt(lidDue)).toBe("open-lid");
  });

  it("opens the lid step for users already prompted this version", () => {
    // 已弹过本版本的老用户：不再查系统权限（notification / privacy 可以是 null）。
    expect(
      decideMacPermissionsPrompt({
        ...lidDue,
        promptedVersion: "0.4.5",
        notification: null,
        privacy: null,
      }),
    ).toBe("open-lid");
  });

  it("keeps the full wizard when a permission is missing", () => {
    const privacy = { ...ALL_GRANTED, screen_recording: "not_granted" } as const;
    expect(decideMacPermissionsPrompt({ ...lidDue, privacy })).toBe("open");
  });

  it("waits for the lid status before deciding", () => {
    expect(decideMacPermissionsPrompt({ ...lidDue, lidPromptDue: null })).toBe("wait");
    expect(
      decideMacPermissionsPrompt({ ...lidDue, promptedVersion: "0.4.5", lidPromptDue: null }),
    ).toBe("wait");
  });

  it("never prompts again once the lid step was handled, or when it is on / unsupported", () => {
    expect(decideMacPermissionsPrompt({ ...lidDue, lidSettled: true })).toBe("mark");
    expect(
      decideMacPermissionsPrompt({ ...lidDue, lidSettled: true, promptedVersion: "0.4.5" }),
    ).toBe("skip");
    expect(decideMacPermissionsPrompt({ ...lidDue, lidPromptDue: false })).toBe("mark");
    expect(
      decideMacPermissionsPrompt({ ...lidDue, lidPromptDue: false, promptedVersion: "0.4.5" }),
    ).toBe("skip");
  });

  it("still skips before onboarding and on Windows", () => {
    expect(decideMacPermissionsPrompt({ ...lidDue, setupCompleted: false })).toBe("skip");
    expect(decideMacPermissionsPrompt({ ...lidDue, macOS: false })).toBe("skip");
  });
});

describe("hasPendingMacPermission", () => {
  it("treats unconfirmed folders as pending but ignores a missing browser", () => {
    expect(hasPendingMacPermission("authorized", { ...ALL_GRANTED, files: "unknown" })).toBe(true);
    expect(
      hasPendingMacPermission("authorized", { ...ALL_GRANTED, automation: "unavailable" }),
    ).toBe(false);
  });

  it("treats unconfirmed iCloud Drive as pending unless iCloud Drive is off", () => {
    expect(hasPendingMacPermission("authorized", { ...ALL_GRANTED, icloud_drive: "unknown" })).toBe(
      true,
    );
    expect(
      hasPendingMacPermission("authorized", { ...ALL_GRANTED, icloud_drive: "not_granted" }),
    ).toBe(true);
    expect(
      hasPendingMacPermission("authorized", { ...ALL_GRANTED, icloud_drive: "unavailable" }),
    ).toBe(false);
  });

  it("never treats optional app automation as pending", () => {
    expect(hasPendingMacPermission("authorized", ALL_GRANTED)).toBe(false);
  });

  it("never treats the optional microphone as pending", () => {
    for (const microphone of ["not_granted", "unknown", "unavailable", "granted"] as const) {
      expect(hasPendingMacPermission("authorized", { ...ALL_GRANTED, microphone })).toBe(false);
    }
    expect(
      decideMacPermissionsPrompt({
        ...base,
        promptedVersion: undefined,
        privacy: { ...ALL_GRANTED, microphone: "not_granted" },
      }),
    ).toBe("mark");
  });
});
