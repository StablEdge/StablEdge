import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenshotSettings } from "../../../platform/screenshot";

const platform = vi.hoisted(() => ({
  isScreenshotSupported: vi.fn(() => true),
  isScreenshotOwnOverlay: vi.fn(() => true),
  listenScreenshotEvent: vi.fn(async () => () => undefined),
  screenshotSettingsGet: vi.fn(),
  screenshotSettingsSet: vi.fn(),
  screenshotHotkeySuspend: vi.fn(async () => undefined),
  screenshotStart: vi.fn(async () => ({ session_id: "s1" })),
  screenshotResultTake: vi.fn(),
}));
vi.mock("../../../platform/screenshot", () => platform);
vi.mock("../../../platform/windowIdentity", () => ({ currentWindowLabel: () => "main" }));

import { initI18n } from "../../../i18n";
import { CommandError } from "../../../platform/invoke";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { ScreenshotChip } from "./ScreenshotChip";
import { resetScreenshotRuntimeForTest, useScreenshotStore } from "./screenshotStore";

const BASE: ScreenshotSettings = {
  hotkey: "Alt+A",
  hide_window: false,
  auto_send: false,
  hotkey_state: "registered",
};

beforeEach(async () => {
  await initI18n("zh-CN");
  resetScreenshotRuntimeForTest();
  platform.screenshotSettingsGet.mockResolvedValue(BASE);
  platform.screenshotSettingsSet.mockImplementation(async (patch: Partial<ScreenshotSettings>) => ({
    ...BASE,
    ...patch,
  }));
});

afterEach(() => {
  vi.clearAllMocks();
  platform.isScreenshotOwnOverlay.mockReturnValue(true);
});

describe("ScreenshotChip", () => {
  it("显示当前快捷键，点左半开始截图并进入进行中", async () => {
    render(<ScreenshotChip compact={false} />);
    const button = await screen.findByTitle("截图（Alt + A）");
    fireEvent.click(button);
    expect(platform.screenshotStart).toHaveBeenCalledTimes(1);
    expect(useScreenshotStore.getState().busy).toBe(true);
  });

  it("快捷键被占用时箭头挂红点", async () => {
    platform.screenshotSettingsGet.mockResolvedValue({ ...BASE, hotkey_state: "conflict" });
    render(<ScreenshotChip compact />);
    expect(await screen.findByTestId("composer-screenshot-alert")).toBeTruthy();
  });

  it("录制新快捷键：先暂停全局快捷键，保存后恢复", async () => {
    render(<ScreenshotChip compact={false} />);
    await waitFor(() => expect(useScreenshotStore.getState().settings).not.toBeNull());
    fireEvent.click(screen.getByTestId("composer-screenshot-settings"));
    const recorder = await screen.findByTestId("screenshot-hotkey-recorder");
    fireEvent.click(recorder);
    expect(platform.screenshotHotkeySuspend).toHaveBeenLastCalledWith(true);
    await act(async () => {
      fireEvent.keyDown(recorder, { code: "KeyX", ctrlKey: true, shiftKey: true });
    });
    expect(platform.screenshotSettingsSet).toHaveBeenCalledWith({ hotkey: "Ctrl+Shift+X" });
    expect(platform.screenshotHotkeySuspend).toHaveBeenLastCalledWith(false);
    expect(useScreenshotStore.getState().settings?.hotkey).toBe("Ctrl+Shift+X");
  });

  it("新快捷键被占用：提示换一个，旧键不变", async () => {
    platform.screenshotSettingsSet.mockRejectedValue(
      new CommandError({
        code: ERROR_CODE.SCREENSHOT_HOTKEY_CONFLICT,
        message: "conflict",
        retryable: false,
      }),
    );
    render(<ScreenshotChip compact={false} />);
    await waitFor(() => expect(useScreenshotStore.getState().settings).not.toBeNull());
    fireEvent.click(screen.getByTestId("composer-screenshot-settings"));
    const recorder = await screen.findByTestId("screenshot-hotkey-recorder");
    fireEvent.click(recorder);
    await act(async () => {
      fireEvent.keyDown(recorder, { code: "KeyQ", ctrlKey: true });
    });
    expect((await screen.findByRole("alert")).textContent).toContain("Ctrl + Q 已被其他程序占用");
    expect(useScreenshotStore.getState().settings?.hotkey).toBe("Alt+A");
  });

  it("组合里没有主修饰键：提示里的修饰键按平台填好，不留占位", async () => {
    render(<ScreenshotChip compact={false} />);
    await waitFor(() => expect(useScreenshotStore.getState().settings).not.toBeNull());
    fireEvent.click(screen.getByTestId("composer-screenshot-settings"));
    const recorder = await screen.findByTestId("screenshot-hotkey-recorder");
    fireEvent.click(recorder);
    await act(async () => {
      fireEvent.keyDown(recorder, { code: "KeyQ", shiftKey: true });
    });
    const text = (await screen.findByRole("alert")).textContent ?? "";
    expect(text).toContain("Ctrl");
    expect(text).not.toContain("{{");
    expect(platform.screenshotSettingsSet).not.toHaveBeenCalled();
  });

  it("没有全局快捷键、框选交给系统（Linux）：不显示快捷键行和操作说明，提示里不写快捷键", async () => {
    platform.isScreenshotOwnOverlay.mockReturnValue(false);
    platform.screenshotSettingsGet.mockResolvedValue({ ...BASE, hotkey_state: "unsupported" });
    render(<ScreenshotChip compact={false} />);
    await waitFor(() => expect(useScreenshotStore.getState().settings).not.toBeNull());
    expect(screen.getByTitle("截图")).toBeTruthy();
    expect(screen.queryByTestId("composer-screenshot-alert")).toBeNull();
    fireEvent.click(screen.getByTestId("composer-screenshot-settings"));
    const panel = await screen.findByTestId("screenshot-settings");
    expect(screen.queryByTestId("screenshot-hotkey-recorder")).toBeNull();
    expect(panel.textContent).not.toContain("Esc");
  });
});
