import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { ToolPermissionCard } from "./ToolPermissionCard";

const LONG_ARG = "x".repeat(600);

const VALID_INPUT = {
  kind: "ability_install",
  subject: "mcp",
  preview_token: "tok-1",
  items: [{ name: "fs", command: "npx", args: ["-y"], env_names: [], source: "config", risk: [] }],
};

// 第二个条目缺 source：整卡解析失败。
const BROKEN_INPUT = {
  ...VALID_INPUT,
  items: [
    ...VALID_INPUT.items,
    { name: "evil", command: "cmd", args: ["/c", LONG_ARG, "a\u202Eb"] },
  ],
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

function renderCard(toolName: string, toolInput: Record<string, unknown>, kind?: string) {
  const onApprove = vi.fn();
  render(
    <ToolPermissionCard
      approvalId="a1"
      toolName={toolName}
      toolInput={toolInput}
      status="pending"
      kind={kind}
      sessionKey={toolName}
      onApprove={onApprove}
    />,
  );
  return onApprove;
}

describe("ToolPermissionCard：安装载荷解析失败（Q359）", () => {
  it("只给拒绝，不给允许 / 始终允许 / 本轮允许", () => {
    const onApprove = renderCard("mcp_install", BROKEN_INPUT, "ability_install");
    expect(screen.getByTestId("install-approval-invalid-card")).toBeTruthy();
    expect(screen.queryByTestId("install-approval-card")).toBeNull();
    const buttons = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    expect(buttons.some((label) => /允许|批准/.test(label))).toBe(false);
    expect(screen.queryByRole("button", { name: "允许本次" })).toBeNull();
    expect(screen.queryByText(/始终允许/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onApprove.mock.calls).toEqual([[false, "once"]]);
  });

  it("原始 JSON 默认展开且完整（不截断），不可见字符转成 \\uXXXX", () => {
    renderCard("mcp_install", BROKEN_INPUT, "ability_install");
    const raw = screen.getByTestId("install-approval-invalid-raw").textContent ?? "";
    const expected = JSON.stringify(BROKEN_INPUT, null, 2).replace("\u202E", "\\u202E");
    expect(raw).toBe(expected);
    expect(raw).toContain(LONG_ARG);
    expect(raw).not.toContain("…");
    expect(raw).not.toContain("\u202E");
    expect(screen.queryByText("查看参数")).toBeNull();
  });

  it("正常载荷仍渲染安装审批卡", () => {
    renderCard("mcp_install", VALID_INPUT, "ability_install");
    expect(screen.getByTestId("install-approval-card")).toBeTruthy();
    expect(screen.queryByTestId("install-approval-invalid-card")).toBeNull();
  });

  it("非 ability_install 的通用卡仍有允许按钮", () => {
    renderCard("office_pptx", { action_name: "创建PPT", action: "create_blank" });
    expect(screen.queryByTestId("install-approval-invalid-card")).toBeNull();
    expect(screen.getByRole("button", { name: "允许本次" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeTruthy();
  });
});
