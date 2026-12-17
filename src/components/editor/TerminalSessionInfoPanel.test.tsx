import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TerminalSessionInfo } from "../../generated/commands";

const suspendBrowserViews = vi.hoisted(() => vi.fn());

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: suspendBrowserViews,
}));

import { TerminalSessionInfoPanel } from "./TerminalSessionInfoPanel";

const SESSION = {
  process_id: 42,
  shell: "pwsh",
  status: "running",
  created_at_ms: 1,
  owner: "user",
  cwd: "C:\\workspace",
  command: null,
  exit_code: null,
} as unknown as TerminalSessionInfo;

describe("TerminalSessionInfoPanel", () => {
  it("仅在信息下拉实际打开时挂起浏览器子视图", () => {
    const props = { onToggle: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(
      <TerminalSessionInfoPanel session={SESSION} open={false} {...props} />,
    );
    expect(suspendBrowserViews).toHaveBeenLastCalledWith(false);

    rerender(<TerminalSessionInfoPanel session={SESSION} open {...props} />);
    expect(suspendBrowserViews).toHaveBeenLastCalledWith(true);
  });

  it("按钮平时半透明（看得见但不抢字），悬停或聚焦全显，打开信息时常显（P-046 改 U-07）", () => {
    const props = { onToggle: vi.fn(), onClose: vi.fn() };
    const { rerender, getByRole } = render(
      <TerminalSessionInfoPanel session={SESSION} open={false} {...props} />,
    );
    const idle = getByRole("button");
    expect(idle).toHaveClass("opacity-40", "hover:opacity-100", "focus-visible:opacity-100");
    expect(idle).not.toHaveClass("opacity-0");

    rerender(<TerminalSessionInfoPanel session={SESSION} open {...props} />);
    const opened = getByRole("button");
    expect(opened).toHaveClass("opacity-100");
    expect(opened).not.toHaveClass("opacity-0");
  });
});
