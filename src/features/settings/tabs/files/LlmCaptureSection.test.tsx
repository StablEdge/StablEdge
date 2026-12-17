import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n, tSettings } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";

const { sidecarFetch, invokeCmd } = vi.hoisted(() => ({
  sidecarFetch: vi.fn(),
  invokeCmd: vi.fn(),
}));

vi.mock("../../../../platform/sidecar", () => ({ sidecarFetch }));
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd,
}));

import { LlmCaptureSection } from "./LlmCaptureSection";

const DIR = "C:/logs/llm-captures";
const ENDPOINT = "/api/v1/diagnostics/llm-capture";

function stateOf(enabled: boolean, envForced = false) {
  return { enabled, env_forced: envForced, directory: DIR };
}

describe("LlmCaptureSection", () => {
  beforeEach(async () => {
    await initI18n("en-US");
    sidecarFetch.mockReset();
    invokeCmd.mockReset();
  });

  it("点一次按钮开始记录，再点一次停止", async () => {
    sidecarFetch.mockImplementation(async (_path: string, init?: RequestInit) => {
      if (!init) return stateOf(false);
      const body = JSON.parse(String(init.body)) as { enabled: boolean };
      return stateOf(body.enabled);
    });
    render(<LlmCaptureSection />);

    const start = await screen.findByRole("button", { name: "Start recording" });
    expect(screen.getByText(tSettings("files.capture.idle"))).toBeTruthy();
    fireEvent.click(start);

    const stop = await screen.findByRole("button", { name: "Stop recording" });
    expect(sidecarFetch).toHaveBeenLastCalledWith(
      ENDPOINT,
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ enabled: true }) }),
    );
    fireEvent.click(stop);
    await screen.findByRole("button", { name: "Start recording" });
    expect(sidecarFetch).toHaveBeenLastCalledWith(
      ENDPOINT,
      expect.objectContaining({ body: JSON.stringify({ enabled: false }) }),
    );
  });

  it("L12：常驻明文落盘的风险说明，记录目录单列一行并能打开", async () => {
    sidecarFetch.mockResolvedValue(stateOf(false));
    invokeCmd.mockResolvedValue(undefined);
    render(<LlmCaptureSection />);

    const open = await screen.findByRole("button", { name: "Open folder" });
    expect(screen.getByText(tSettings("files.capture.warning"))).toBeTruthy();
    expect(screen.getByText(DIR)).toBeTruthy();
    fireEvent.click(open);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: DIR }));
  });

  it("记录目录打不开时就地说明", async () => {
    sidecarFetch.mockResolvedValue(stateOf(false));
    invokeCmd.mockRejectedValue(new Error("VALIDATION_FAILED"));
    render(<LlmCaptureSection />);

    fireEvent.click(await screen.findByRole("button", { name: "Open folder" }));
    expect(await screen.findByText(tSettings("files.capture.openDirFailed"))).toBeTruthy();
  });

  it("环境变量强制打开时按钮不可用", async () => {
    sidecarFetch.mockResolvedValue(stateOf(true, true));
    render(<LlmCaptureSection />);
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    expect((stop as HTMLButtonElement).disabled).toBe(true);
  });

  it("读取失败时提示错误", async () => {
    const cause = new Error("boom");
    sidecarFetch.mockRejectedValue(cause);
    render(<LlmCaptureSection />);
    const message = tSettings("files.capture.failed", { error: String(cause) });
    expect(message).toContain("boom");
    await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
  });
});
