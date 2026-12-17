import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  PREF_KEY_VOICE_DICTATION,
  VOICE_DICTATION_PREF_OFF,
  VOICE_PAUSE_DEFAULT_MS,
  VOICE_PAUSE_MAX_MS,
  VOICE_PAUSE_MIN_MS,
} from "./constants";
import { parsePauseMs, pauseOptionValues } from "./useComposerDictation";
import { VOICE_REASON_KEY, VoiceDictationSettings } from "./VoiceDictationSettings";
import { resetVoiceCapabilityForTests } from "./voiceCapabilityStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: invokeCmdMock,
}));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  resetVoiceCapabilityForTests();
});

describe("VoiceDictationSettings", () => {
  it("maps every unavailable reason to a settings key", () => {
    for (const key of Object.values(VOICE_REASON_KEY)) expect(key).toMatch(/^voice\.reason\./);
  });

  it("shows the reason and rechecks with a forced refresh", async () => {
    invokeCmdMock.mockResolvedValue({ available: false, reason: "disabled" });
    render(<VoiceDictationSettings />);
    const row = await screen.findByTestId("voice-dictation-unavailable");
    expect(row.textContent).not.toContain("voice.reason");
    fireEvent.click(row.querySelector("button")!);
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenLastCalledWith(CMD.VOICE_ASR_CAPABILITY, { refresh: true }),
    );
  });

  it("hides the reason when dictation is available", async () => {
    invokeCmdMock.mockResolvedValue({ available: true, reason: null });
    render(<VoiceDictationSettings />);
    await waitFor(() => expect(invokeCmdMock).toHaveBeenCalled());
    expect(screen.queryByTestId("voice-dictation-unavailable")).toBeNull();
  });

  it("offers whole-second pauses within the host range", () => {
    expect(pauseOptionValues()).toEqual(["1000", "2000", "3000", "4000", "5000"]);
    expect(pauseOptionValues()).toContain(String(VOICE_PAUSE_DEFAULT_MS));
  });

  it("parses the stored pause with default and clamping", () => {
    expect(parsePauseMs(undefined)).toBe(VOICE_PAUSE_DEFAULT_MS);
    expect(parsePauseMs("abc")).toBe(VOICE_PAUSE_DEFAULT_MS);
    expect(parsePauseMs("2000")).toBe(2_000);
    expect(parsePauseMs("1")).toBe(VOICE_PAUSE_MIN_MS);
    expect(parsePauseMs("99999")).toBe(VOICE_PAUSE_MAX_MS);
  });

  it("writes the toggle into ui preferences", async () => {
    invokeCmdMock.mockResolvedValue({ available: true, reason: null });
    const set = vi.fn();
    useUiPreferences.setState({ set } as Partial<ReturnType<typeof useUiPreferences.getState>>);
    render(<VoiceDictationSettings />);
    fireEvent.click(screen.getByRole("switch"));
    expect(set).toHaveBeenCalledWith(PREF_KEY_VOICE_DICTATION, VOICE_DICTATION_PREF_OFF);
  });
});
