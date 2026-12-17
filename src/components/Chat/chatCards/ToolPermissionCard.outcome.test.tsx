import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { ToolPermissionCard } from "./ToolPermissionCard";

beforeAll(async () => {
  await initI18n("zh-CN");
});

// 统一卡片 S4（用户 11-17 定）：审批卡结束后不再整卡消失，原位留一行结局，默认收起，可展开看原文；
// 工具行末尾的 ✓ / X 照留（不在这张卡里）。安装 MCP 的结局行见 McpInstallFollowUp.test。
describe("ToolPermissionCard 结局行", () => {
  it("批准后：「执行命令 运行脚本 · 已允许」，点开看命令原文", async () => {
    const user = userEvent.setup();
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ action_name: "运行脚本", command: "python a.py" }}
        status="approved"
        onApprove={vi.fn()}
      />,
    );
    const outcome = screen.getByTestId("tool-permission-outcome");
    expect(outcome).toHaveAttribute("data-decision-status", "approved");
    expect(outcome).toHaveTextContent("执行命令");
    expect(outcome).toHaveTextContent("运行脚本");
    expect(outcome).toHaveTextContent("已允许");
    expect(outcome).toHaveClass("rounded-chat-block", "bg-chat-block");
    expect(screen.queryByRole("button", { name: "允许本次" })).not.toBeInTheDocument();
    const row = screen.getByRole("button", { expanded: false });
    expect(screen.queryByTestId("decision-outcome-detail")).toBeNull();
    await user.click(row);
    expect(screen.getByTestId("decision-outcome-detail")).toBeInTheDocument();
  });

  it("没有正文的卡（文件修改）结局行不能展开", () => {
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="file_edit"
        toolInput={{ action_name: "改配置", path: "a.json" }}
        kind="file_edit"
        status="approved"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByTestId("tool-permission-outcome")).toHaveTextContent("修改文件");
    // 摘要取路径，Agent 的动作名只兜底（12-01）。
    expect(screen.getByTestId("tool-permission-outcome")).toHaveTextContent("a.json");
    expect(screen.getByTestId("tool-permission-outcome")).not.toHaveTextContent("改配置");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("拒绝后：「调用工具 创建PPT · 已拒绝」，不再有按钮", () => {
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="office_pptx"
        toolInput={{ action_name: "创建PPT", action: "create_blank" }}
        status="denied"
        onApprove={vi.fn()}
      />,
    );
    const outcome = screen.getByTestId("tool-permission-outcome");
    expect(outcome).toHaveAttribute("data-decision-status", "rejected");
    expect(outcome).toHaveTextContent("调用工具");
    expect(outcome).toHaveTextContent("创建PPT");
    expect(outcome).toHaveTextContent("已拒绝");
    expect(screen.queryByRole("button", { name: "允许" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
  });

  it("专用卡（安装 CLI）批准后摘要用条目名，展开看条目", async () => {
    const user = userEvent.setup();
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="cli_install"
        kind="ability_install"
        toolInput={{
          subject: "cli",
          preview_token: "tok-1",
          items: [
            { name: "tsc", command: "npm", args: [], env_names: [], source: "npm", risk: [] },
          ],
        }}
        status="approved"
        onApprove={vi.fn()}
      />,
    );
    const outcome = screen.getByTestId("tool-permission-outcome");
    expect(outcome).toHaveTextContent("tsc");
    expect(outcome).toHaveTextContent("已允许");
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByTestId("install-approved-card")).toBeInTheDocument();
  });
});

// 来源行原来把「子代理」写死在代码里，改读和提问卡同一个 i18n 键。
describe("ToolPermissionCard 来源行", () => {
  it("子代理发起的确认写明来源，文案走 i18n", () => {
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ command: "ls" }}
        subagentLabel="researcher-1"
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("来自子代理 researcher-1")).toBeInTheDocument();
  });
});
