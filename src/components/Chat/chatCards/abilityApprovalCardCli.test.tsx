import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { approvalKindCard } from "./__fixtures__/approvalKindCard";

const CLI_INSTALL_INPUT = {
  kind: "ability_install",
  subject: "cli",
  preview_token: "tok-1",
  items: [
    {
      name: "tsc",
      command: "C:\\Program Files\\nodejs\\npm.cmd",
      args: ["install", "--global", "--no-fund", "--no-audit", "typescript"],
      env_names: [],
      source: "npm",
      risk: ["runs_install_scripts", "existing_entry_kept"],
    },
  ],
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("abilityApprovalCard（subject=cli）", () => {
  it("渲染 CLI 安装卡：标题、来源、命令、两条风险与安装后提示", () => {
    render(
      <>
        {approvalKindCard({
          approvalId: "a1",
          kind: "ability_install",
          mcp: undefined,
          toolInput: CLI_INSTALL_INPUT,
          timing: { remainingSeconds: null, category: "install" },
          onApprove: vi.fn(),
        })}
      </>,
    );
    expect(screen.getByTestId("install-approval-card")).toBeTruthy();
    expect(screen.getByText("安装命令行工具")).toBeTruthy();
    expect(screen.getByText("来源：npm")).toBeTruthy();
    expect(screen.getByTestId("install-approval-command").textContent).toBe(
      "C:\\Program Files\\nodejs\\npm.cmd",
    );
    const risks = screen.getAllByTestId("install-approval-risk").map((node) => node.textContent);
    expect(risks).toHaveLength(2);
    expect(risks.some((text) => text?.includes("安装脚本"))).toBe(true);
    expect(risks.some((text) => text?.includes("同名"))).toBe(true);
    expect(risks.some((text) => text?.startsWith("风险提示："))).toBe(false);
    expect(screen.getByText(/能力中心 › CLI/)).toBeTruthy();
    expect(screen.queryByTestId("install-approval-secret-hint")).toBeNull();
  });

  it("参数含疑似明文密钥时显示提示并标红该参数（Q282）", () => {
    const item = {
      ...CLI_INSTALL_INPUT.items[0],
      args: ["install", "--api-key", "sk-abcdefghijklmnopqrstuv"],
    };
    render(
      <>
        {approvalKindCard({
          approvalId: "a2",
          kind: "ability_install",
          mcp: undefined,
          toolInput: { ...CLI_INSTALL_INPUT, items: [item] },
          timing: { remainingSeconds: null, category: "install" },
          onApprove: vi.fn(),
        })}
      </>,
    );
    expect(screen.getByTestId("install-approval-secret-hint").textContent).toContain(
      "环境变量引用",
    );
    const secret = screen.getByText("sk-abcdefghijklmnopqrstuv");
    expect(secret.dataset.secret).toBe("true");
    expect(secret.className).toContain("text-danger");
    expect(screen.getByText("--api-key").dataset.secret).toBe("false");
  });
});
