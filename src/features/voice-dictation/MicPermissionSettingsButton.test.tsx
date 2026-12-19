// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ERROR_CODE } from "../../platform/errorCodes";
import { DICTATION_IDLE, failed } from "./dictationState";
import { MIC_PERMISSION_SETTINGS_TESTID } from "./MicPermissionSettingsButton";
import type { VoiceDictationController } from "./useVoiceDictation";
import { VoiceDictationStrip } from "./VoiceDictationStrip";

const os = vi.hoisted(() => ({ mac: true }));
const openSettings = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/os", () => ({ isMacOS: () => os.mac }));
vi.mock("../../platform/systemPrivacy", () => ({ openSystemPrivacySettings: openSettings }));

function controller(code: string): VoiceDictationController {
  return {
    state: failed(code, "detail"),
    sendPending: false,
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
    noteActivity: vi.fn(),
    finishThen: vi.fn(),
    dismissError: vi.fn(),
  };
}

/** mac：麦克风权限被拒时，听写错误条带「打开系统设置」直达隐私 › 麦克风。 */
describe("VoiceDictationStrip · 麦克风权限", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    os.mac = true;
    openSettings.mockClear();
  });

  it("权限被拒时显示专门文案和打开系统设置", () => {
    render(
      <VoiceDictationStrip dictation={controller(ERROR_CODE.VOICE_INPUT_PERMISSION_DENIED)} />,
    );
    expect(screen.getByTestId("voice-dictation-error").textContent).toContain("麦克风权限");
    fireEvent.click(screen.getByTestId(MIC_PERMISSION_SETTINGS_TESTID));
    expect(openSettings).toHaveBeenCalledWith("microphone");
  });

  it("其它错误不显示打开系统设置", () => {
    render(<VoiceDictationStrip dictation={controller(ERROR_CODE.VOICE_INPUT_NO_SPEECH)} />);
    expect(screen.getByTestId("voice-dictation-error")).toBeTruthy();
    expect(screen.queryByTestId(MIC_PERMISSION_SETTINGS_TESTID)).toBeNull();
  });

  it("非 macOS 不显示打开系统设置", () => {
    os.mac = false;
    render(
      <VoiceDictationStrip dictation={controller(ERROR_CODE.VOICE_INPUT_PERMISSION_DENIED)} />,
    );
    expect(screen.queryByTestId(MIC_PERMISSION_SETTINGS_TESTID)).toBeNull();
  });

  it("空闲时什么都不渲染", () => {
    const idle = { ...controller(ERROR_CODE.VOICE_INPUT_FAILED), state: DICTATION_IDLE };
    const { container } = render(<VoiceDictationStrip dictation={idle} />);
    expect(container.textContent).toBe("");
  });
});
