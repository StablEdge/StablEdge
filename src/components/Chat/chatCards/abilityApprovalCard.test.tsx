import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { approvalKindCard } from "./__fixtures__/approvalKindCard";
import { ToolPermissionCard } from "./ToolPermissionCard";

const INSTALL_INPUT = {
  kind: "ability_install",
  subject: "mcp",
  preview_token: "tok-1",
  items: [{ name: "fs", command: "npx", args: ["-y"], env_names: [], source: "config", risk: [] }],
};

const MCP_CARD = { server: "fs", tool: "write_file", choices: ["once", "deny"] };

const TIMING = { remainingSeconds: null, category: "install" };

function dispatch(kind: string | undefined, mcp: unknown, toolInput: Record<string, unknown>) {
  return approvalKindCard({
    approvalId: "a1",
    kind,
    mcp,
    toolInput,
    timing: TIMING,
    onApprove: vi.fn(),
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("abilityApprovalCard", () => {
  it("按 kind 分派到 MCP 工具卡或安装卡", () => {
    render(<>{dispatch("mcp_tool", MCP_CARD, {})}</>);
    expect(screen.getByTestId("mcp-approval-card")).toBeTruthy();
  });

  it("ability_install 走安装卡", () => {
    render(<>{dispatch("ability_install", undefined, INSTALL_INPUT)}</>);
    expect(screen.getByTestId("install-approval-card")).toBeTruthy();
  });

  it("kind 不认识或载荷不完整时返回 null", () => {
    expect(dispatch(undefined, MCP_CARD, INSTALL_INPUT)).toBeNull();
    expect(dispatch("mcp_tool", {}, INSTALL_INPUT)).toBeNull();
    expect(dispatch("ability_install", MCP_CARD, { subject: "mcp" })).toBeNull();
  });

  it("ToolPermissionCard 收到安装卡时只给批准 / 拒绝", () => {
    const onApprove = vi.fn();
    render(
      <ToolPermissionCard
        approvalId="a2"
        toolName="mcp_install"
        toolInput={INSTALL_INPUT}
        status="pending"
        kind="ability_install"
        sessionKey="mcp_install"
        approvalScope="single_call"
        onApprove={onApprove}
      />,
    );
    expect(screen.getByTestId("install-approval-card")).toBeTruthy();
    expect(screen.queryByText(/本轮/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "批准安装" }));
    expect(onApprove).toHaveBeenCalledWith(true, "once");
  });
});
