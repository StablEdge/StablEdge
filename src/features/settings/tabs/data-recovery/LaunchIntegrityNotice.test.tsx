/**
 * X10：升级后的异常提示可以脱离数据找回页单独渲染（组合层放到「数据与存储」顶部）。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../../platform/commands";

const invokeCmd = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}|${JSON.stringify(opts)}` : key,
  }),
}));
vi.mock("../../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../../../platform/accountScope", () => ({
  captureAccountScopeToken: () => "scope",
}));

import { LaunchIntegrityNotice } from "./LaunchIntegrityNotice";

describe("LaunchIntegrityNotice", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
  });

  it("没有新异常时什么都不渲染", async () => {
    invokeCmd.mockResolvedValueOnce({ unacknowledgedNewOrphanCount: 0, appVersion: "0.4.5" });
    const { container } = render(<LaunchIntegrityNotice />);
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.STORAGE_LAUNCH_INTEGRITY_STATUS, {
        scopeToken: "scope",
      }),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("单独渲染时主动提示，确认后收起", async () => {
    invokeCmd
      .mockResolvedValueOnce({ unacknowledgedNewOrphanCount: 2, appVersion: "0.4.5" })
      .mockResolvedValueOnce({ unacknowledgedNewOrphanCount: 0, appVersion: "0.4.5" });
    const { container } = render(<LaunchIntegrityNotice />);
    expect(
      await screen.findByText(/dataRecovery\.integrity\.newOrphans\|.*"count":2/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.integrity.acknowledge" }));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.STORAGE_LAUNCH_INTEGRITY_ACKNOWLEDGE, {
        scopeToken: "scope",
      }),
    );
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
