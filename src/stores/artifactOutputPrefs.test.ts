// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.hoisted(() => vi.fn());
const scopeToken = vi.hoisted(() => ({ value: "scope-token" as string | null }));

vi.mock("../platform/invoke", () => ({
  invokeCommand: invokeCommandMock,
  CommandError: { is: () => false },
}));
vi.mock("../platform/accountScope", () => ({
  captureAccountScopeToken: () => scopeToken.value,
}));

import { CMD } from "../platform/commands";
import { STORAGE_KEY } from "../platform/storage";
import {
  DEFAULT_ARTIFACT_REMINDERS,
  PREF_KEY_ARTIFACTS_REMINDER_BADGE as BADGE,
  PREF_KEY_ARTIFACTS_REMINDER_PEEK as PEEK,
  migrateLegacyArtifactReminders,
  readArtifactReminders,
  writeArtifactReminders,
} from "./artifactOutputPrefs";
import { cancelPendingUiPrefSavesForTest, useUiPreferences } from "./uiPreferencesStore";

const LEGACY = STORAGE_KEY.SE_ARTIFACT_REMINDERS_V1;
const setCalls = () => invokeCommandMock.mock.calls.filter(([cmd]) => cmd === CMD.UI_PREF_SET);

describe("artifactOutputPrefs", () => {
  beforeEach(() => {
    cancelPendingUiPrefSavesForTest();
    localStorage.removeItem(LEGACY);
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue(undefined);
    scopeToken.value = "scope-token";
    useUiPreferences.setState({ loaded: true, loadFailed: false, values: {} });
  });

  it("defaults to both reminders on", () => {
    expect(readArtifactReminders()).toEqual(DEFAULT_ARTIFACT_REMINDERS);
  });

  it('round-trips the reminder switches through ui_pref "1" / "0"', () => {
    writeArtifactReminders({ peek: false, badge: true });
    expect(useUiPreferences.getState().values).toMatchObject({ [PEEK]: "0", [BADGE]: "1" });
    expect(readArtifactReminders()).toEqual({ peek: false, badge: true });
  });

  it("moves the legacy localStorage value into ui_pref, then removes it", async () => {
    localStorage.setItem(LEGACY, '{"peek":false,"badge":true}');
    await migrateLegacyArtifactReminders();
    expect(setCalls().map(([, args]) => args)).toEqual([
      { key: PEEK, value: "0", scopeToken: "scope-token" },
      { key: BADGE, value: "1", scopeToken: "scope-token" },
    ]);
    expect(readArtifactReminders()).toEqual({ peek: false, badge: true });
    expect(localStorage.getItem(LEGACY)).toBeNull();
  });

  it("is safe to rerun: keys already in ui_pref are not overwritten", async () => {
    useUiPreferences.setState({ values: { [PEEK]: "1" } });
    localStorage.setItem(LEGACY, '{"peek":false,"badge":false}');
    await migrateLegacyArtifactReminders();
    expect(setCalls().map(([, args]) => (args as { key: string }).key)).toEqual([BADGE]);
    expect(readArtifactReminders()).toEqual({ peek: true, badge: false });
    expect(localStorage.getItem(LEGACY)).toBeNull();
  });

  it("keeps the legacy value when the write fails or prefs are not loaded yet", async () => {
    localStorage.setItem(LEGACY, '{"peek":false}');
    invokeCommandMock.mockRejectedValue(new Error("disk"));
    await migrateLegacyArtifactReminders();
    expect(localStorage.getItem(LEGACY)).not.toBeNull();

    invokeCommandMock.mockReset();
    useUiPreferences.setState({ loaded: false });
    await migrateLegacyArtifactReminders();
    expect(setCalls()).toHaveLength(0);
    expect(localStorage.getItem(LEGACY)).not.toBeNull();
  });

  it("drops malformed legacy data without writing anything", async () => {
    localStorage.setItem(LEGACY, "not json");
    await migrateLegacyArtifactReminders();
    expect(setCalls()).toHaveLength(0);
    expect(localStorage.getItem(LEGACY)).toBeNull();
    expect(readArtifactReminders()).toEqual(DEFAULT_ARTIFACT_REMINDERS);
  });
});
