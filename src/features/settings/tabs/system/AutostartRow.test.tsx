/**
 * 设置 → 系统 → 开机启动开关：展示宿主状态、切换成功写回、失败回滚并提示、
 * 平台不支持时隐藏。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { AutostartRow } from "./AutostartRow";

const getAutostartStatus = vi.fn();
const setAutostartEnabled = vi.fn();

vi.mock("../../../../platform/autostart", () => ({
  getAutostartStatus: () => getAutostartStatus(),
  setAutostartEnabled: (enabled: boolean) => setAutostartEnabled(enabled),
}));

const TOGGLE_NAME = "开机启动";

describe("AutostartRow", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    getAutostartStatus.mockReset();
    setAutostartEnabled.mockReset();
  });

  it("展示宿主读到的开启状态", async () => {
    getAutostartStatus.mockResolvedValue({ supported: true, enabled: true });
    render(<AutostartRow onError={vi.fn()} />);
    const toggle = await screen.findByRole("switch", { name: TOGGLE_NAME });
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("切换成功后以宿主返回值为准", async () => {
    getAutostartStatus.mockResolvedValue({ supported: true, enabled: false });
    setAutostartEnabled.mockResolvedValue({ supported: true, enabled: true });
    const onError = vi.fn();
    render(<AutostartRow onError={onError} />);

    fireEvent.click(await screen.findByRole("switch", { name: TOGGLE_NAME }));

    await waitFor(() => expect(setAutostartEnabled).toHaveBeenCalledWith(true));
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: TOGGLE_NAME })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
    expect(onError).not.toHaveBeenCalled();
  });

  it("切换失败回滚并提示", async () => {
    getAutostartStatus.mockResolvedValue({ supported: true, enabled: false });
    setAutostartEnabled.mockRejectedValue(new Error("access denied"));
    const onError = vi.fn();
    render(<AutostartRow onError={onError} />);

    fireEvent.click(await screen.findByRole("switch", { name: TOGGLE_NAME }));

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0][0]).toContain("access denied");
    expect(screen.getByRole("switch", { name: TOGGLE_NAME })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("打开时顺带关掉了纯终端宿主的自启项，提示一句", async () => {
    getAutostartStatus.mockResolvedValue({
      supported: true,
      enabled: false,
      otherEnabled: true,
      otherDisabled: false,
    });
    setAutostartEnabled.mockResolvedValue({
      supported: true,
      enabled: true,
      otherEnabled: false,
      otherDisabled: true,
    });
    render(<AutostartRow onError={vi.fn()} />);
    expect(await screen.findByText(/纯终端宿主的开机自启现在开着/)).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("switch", { name: TOGGLE_NAME }));

    expect(await screen.findByText(/已关掉纯终端宿主的开机自启/)).toBeInTheDocument();
  });

  it("平台不支持时不渲染开关", async () => {
    getAutostartStatus.mockResolvedValue({ supported: false, enabled: false });
    render(<AutostartRow onError={vi.fn()} />);
    await waitFor(() => expect(getAutostartStatus).toHaveBeenCalled());
    expect(screen.queryByRole("switch", { name: TOGGLE_NAME })).toBeNull();
  });
});
