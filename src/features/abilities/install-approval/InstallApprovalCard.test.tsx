import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { InstallApprovalCard } from "./InstallApprovalCard";
import { installApprovalOf } from "./index";
import { parseInstallApproval, type InstallApprovalPayload } from "./installApprovalPayload";

const SECRET_VALUE = "sk-should-never-render";

const MCP_PAYLOAD = {
  kind: "ability_install",
  subject: "mcp",
  preview_token: "tok-1",
  items: [
    {
      name: "fs",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "D:\\work"],
      env_names: ["GITHUB_TOKEN"],
      source: "config",
      risk: ["has_env_secrets"],
      // 载荷契约里没有 env 值；就算混进来也不能显示。
      env: { GITHUB_TOKEN: SECRET_VALUE },
    },
    {
      name: "local",
      command: "./server.exe",
      args: [],
      env_names: [],
      source: "config",
      risk: ["relative_command", "launcher_not_allowlisted"],
    },
  ],
};

const CLI_PAYLOAD = {
  kind: "ability_install",
  subject: "cli",
  preview_token: "tok-2",
  items: [
    {
      name: "ripgrep",
      command: "winget",
      args: ["install", "rg"],
      env_names: [],
      source: "winget",
      risk: [],
    },
  ],
};

const TIMING = { remainingSeconds: null, category: "install" };

function renderCard(raw: unknown) {
  const payload = parseInstallApproval(raw) as InstallApprovalPayload;
  const onApprove = vi.fn();
  render(<InstallApprovalCard payload={payload} timing={TIMING} onApprove={onApprove} />);
  return onApprove;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("安装审批卡载荷", () => {
  it("kind 不对或载荷不完整时返回 null", () => {
    expect(installApprovalOf("mcp_tool", MCP_PAYLOAD)).toBeNull();
    expect(installApprovalOf("ability_install", { ...MCP_PAYLOAD, subject: "x" })).toBeNull();
    expect(installApprovalOf("ability_install", { ...MCP_PAYLOAD, preview_token: "" })).toBeNull();
    expect(installApprovalOf("ability_install", { ...MCP_PAYLOAD, items: [] })).toBeNull();
    const broken = { ...MCP_PAYLOAD, items: [...MCP_PAYLOAD.items, { name: "x" }] };
    expect(installApprovalOf("ability_install", broken)).toBeNull();
  });

  it("只取变量名，不保留 env 值", () => {
    const payload = installApprovalOf("ability_install", MCP_PAYLOAD);
    expect(payload?.items[0].envNames).toEqual(["GITHUB_TOKEN"]);
    expect(JSON.stringify(payload)).not.toContain(SECRET_VALUE);
  });
});

describe("安装审批卡", () => {
  it("MCP：显示名称、命令、参数、变量名、来源和写入后不启用的提示", () => {
    renderCard(MCP_PAYLOAD);
    expect(screen.getByText("安装 MCP 连接器")).toBeTruthy();
    expect(screen.getAllByTestId("install-approval-item")).toHaveLength(2);
    expect(screen.getByText("@modelcontextprotocol/server-filesystem")).toBeTruthy();
    expect(screen.getByText("GITHUB_TOKEN")).toBeTruthy();
    expect(screen.getAllByText("来源：配置")).toHaveLength(2);
    expect(screen.getByText(/写入后默认不启用/)).toBeTruthy();
    expect(screen.getByTestId("install-approval-card").textContent).not.toContain(SECRET_VALUE);
  });

  it("命令可疑时标红，风险逐条翻译", () => {
    renderCard(MCP_PAYLOAD);
    const [npx, local] = screen.getAllByTestId("install-approval-command");
    expect(npx.dataset.danger).toBe("false");
    expect(local.dataset.danger).toBe("true");
    expect(local.className).toContain("text-danger");
    expect(screen.getAllByTestId("install-approval-risk")).toHaveLength(3);
    expect(screen.getByText(/相对路径/)).toBeTruthy();
  });

  it("CLI：标题按 subject，没有 MCP 的启用提示", () => {
    renderCard(CLI_PAYLOAD);
    expect(screen.getByText("安装命令行工具")).toBeTruthy();
    expect(screen.getByText("来源：winget")).toBeTruthy();
    expect(screen.queryByText(/写入后默认不启用/)).toBeNull();
  });

  it("MCP：参数含疑似明文密钥时显示提示并标红该参数（Q282）", () => {
    const raw = {
      ...MCP_PAYLOAD,
      items: [
        {
          ...MCP_PAYLOAD.items[0],
          args: ["-y", "server-github", "--token=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123"],
        },
      ],
    };
    const onApprove = renderCard(raw);
    expect(screen.getByTestId("install-approval-secret-hint").textContent).toContain("明文密钥");
    const secret = screen.getByText("--token=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123");
    expect(secret.dataset.secret).toBe("true");
    expect(secret.className).toContain("text-danger");
    expect(screen.getByText("-y").dataset.secret).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "批准安装" }));
    expect(onApprove.mock.calls).toEqual([[true, "once"]]);
  });

  it("MCP：不含疑似密钥时不显示提示", () => {
    renderCard(MCP_PAYLOAD);
    expect(screen.queryByTestId("install-approval-secret-hint")).toBeNull();
  });

  it("500 字符不含空格的长参数完整出现且可换行（Q359）", () => {
    const longArg = "a".repeat(250) + "b".repeat(250);
    renderCard({ ...CLI_PAYLOAD, items: [{ ...CLI_PAYLOAD.items[0], args: [longArg] }] });
    const card = screen.getByTestId("install-approval-card");
    expect(card.textContent).toContain(longArg);
    const tag = screen.getByText(longArg);
    expect(tag.className).toContain("break-all");
    expect(tag.className).toContain("whitespace-pre-wrap");
    expect(screen.getByTestId("install-approval-command").className).toContain("break-all");
  });

  it("bidi 控制符与零宽字符渲染成字面的 \\uXXXX（Q359）", () => {
    const args = ["evil\u202Etxt.exe", "a\u200Bb", "x\u0007y", "line1\nline2"];
    renderCard({
      ...CLI_PAYLOAD,
      items: [{ ...CLI_PAYLOAD.items[0], command: "win\uFEFFget", args }],
    });
    const text = screen.getByTestId("install-approval-card").textContent ?? "";
    expect(text).toContain("evil\\u202Etxt.exe");
    expect(text).toContain("a\\u200Bb");
    expect(text).toContain("x\\u0007y");
    expect(text).toContain("line1\nline2");
    expect(screen.getByTestId("install-approval-command").textContent).toBe("win\\uFEFFget");
    for (const raw of ["\u202E", "\u200B", "\u0007", "\uFEFF"]) {
      expect(text).not.toContain(raw);
    }
  });

  it("只有批准和拒绝两个决定按钮，作用域都是 once", () => {
    const onApprove = renderCard(MCP_PAYLOAD);
    expect(screen.queryByText(/本轮/)).toBeNull();
    expect(screen.queryByText(/始终/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "批准安装" }));
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onApprove.mock.calls).toEqual([
      [true, "once"],
      [false, "once"],
    ]);
  });
});
