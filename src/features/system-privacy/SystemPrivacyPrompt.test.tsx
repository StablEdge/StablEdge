import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const isMacOS = vi.hoisted(() => vi.fn(() => true));
const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/os", () => ({ isMacOS }));
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

import { notifyLocalModeGranted } from "../../platform/systemPrivacy";
import { SYSTEM_PRIVACY_TESTID } from "./constants";
import { SystemPrivacyPrompt } from "./SystemPrivacyPrompt";

function status(accessibility: string, screen_recording: string) {
  return { accessibility, screen_recording };
}

describe("SystemPrivacyPrompt", () => {
  beforeEach(() => {
    isMacOS.mockReturnValue(true);
    invokeCmd.mockReset();
  });

  it("asks for macOS permissions after local mode is granted", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === "system_privacy_request") return status("not_granted", "granted");
      return status("not_granted", "granted");
    });
    render(<SystemPrivacyPrompt />);
    expect(screen.queryByTestId(SYSTEM_PRIVACY_TESTID.MODAL)).toBeNull();

    act(() => notifyLocalModeGranted("com.stabledge.pc-control"));
    expect(await screen.findByTestId(SYSTEM_PRIVACY_TESTID.MODAL)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId(SYSTEM_PRIVACY_TESTID.row("accessibility"))).toHaveAttribute(
        "data-state",
        "not_granted",
      ),
    );
    expect(screen.queryByTestId(SYSTEM_PRIVACY_TESTID.action("screen_recording"))).toBeNull();

    fireEvent.click(screen.getByTestId(SYSTEM_PRIVACY_TESTID.action("accessibility")));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("system_privacy_request", { kind: "accessibility" }),
    );
    // 请求过一次后改为引导去系统设置（系统框不会每次都弹）。
    fireEvent.click(await screen.findByTestId(SYSTEM_PRIVACY_TESTID.action("accessibility")));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("system_privacy_open_settings", {
        kind: "accessibility",
      }),
    );
  });

  it("requesting never opens System Settings by itself (it would race the system prompt)", async () => {
    invokeCmd.mockResolvedValue(status("granted", "not_granted"));
    render(<SystemPrivacyPrompt />);
    act(() => notifyLocalModeGranted("com.stabledge.pc-control"));
    fireEvent.click(await screen.findByTestId(SYSTEM_PRIVACY_TESTID.action("screen_recording")));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("system_privacy_request", {
        kind: "screen_recording",
      }),
    );
    await new Promise((r) => setTimeout(r, 1000));
    expect(invokeCmd.mock.calls.map(([cmd]) => cmd)).not.toContain("system_privacy_open_settings");
  });

  it("stays quiet when both permissions are already granted", async () => {
    invokeCmd.mockResolvedValue(status("granted", "granted"));
    render(<SystemPrivacyPrompt />);
    act(() => notifyLocalModeGranted("p"));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith("system_privacy_status", {}));
    expect(screen.queryByTestId(SYSTEM_PRIVACY_TESTID.MODAL)).toBeNull();
  });

  it("never prompts outside macOS", async () => {
    isMacOS.mockReturnValue(false);
    invokeCmd.mockResolvedValue(status("not_granted", "not_granted"));
    render(<SystemPrivacyPrompt />);
    act(() => notifyLocalModeGranted("p"));
    await new Promise((r) => setTimeout(r, 0));
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(screen.queryByTestId(SYSTEM_PRIVACY_TESTID.MODAL)).toBeNull();
  });
});
