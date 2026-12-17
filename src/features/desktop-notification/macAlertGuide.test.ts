// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { STORAGE_KEY } from "../../platform/storage";
import { useSystemReminderStore } from "../system-reminders/systemReminderStore";
import {
  MAC_ALERT_GUIDE_REMINDER_ID,
  maybeShowMacAlertGuide,
  resetMacAlertGuideForTest,
} from "./macAlertGuide";

function guide() {
  return useSystemReminderStore
    .getState()
    .reminders.find((reminder) => reminder.id === MAC_ALERT_GUIDE_REMINDER_ID);
}

describe("macAlertGuide", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY.SE_MAC_ALERT_GUIDE_DISMISSED_V1);
    useSystemReminderStore.getState().reset();
    resetMacAlertGuideForTest();
  });

  it("never shows on Windows / non-mac hosts", () => {
    expect(maybeShowMacAlertGuide(false)).toBe(false);
    expect(guide()).toBeUndefined();
  });

  it("shows once per run on macOS and auto-dismisses", () => {
    expect(maybeShowMacAlertGuide(true)).toBe(true);
    expect(guide()?.autoDismissMs).toBeGreaterThan(0);
    useSystemReminderStore.getState().dismiss(MAC_ALERT_GUIDE_REMINDER_ID);
    expect(maybeShowMacAlertGuide(true)).toBe(false);
    expect(guide()).toBeUndefined();
    expect(localStorage.getItem(STORAGE_KEY.SE_MAC_ALERT_GUIDE_DISMISSED_V1)).toBeNull();
  });

  it("clicking the guide stops it from showing in later runs", async () => {
    maybeShowMacAlertGuide(true);
    await useSystemReminderStore.getState().activate(MAC_ALERT_GUIDE_REMINDER_ID);
    expect(guide()).toBeUndefined();
    expect(localStorage.getItem(STORAGE_KEY.SE_MAC_ALERT_GUIDE_DISMISSED_V1)).toBe("1");
    resetMacAlertGuideForTest();
    expect(maybeShowMacAlertGuide(true)).toBe(false);
  });
});
