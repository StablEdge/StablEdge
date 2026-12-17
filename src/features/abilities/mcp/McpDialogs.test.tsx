import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpImportPreview } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { detail, summary } from "./__fixtures__/mcpFixtures";
import { McpAddDialog } from "./McpAddDialog";
import { McpSecretsTab } from "./McpSecretsTab";
import { McpTrustCardDialog } from "./McpTrustCardDialog";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: invoke,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
}));

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handlers[cmd]?.(args)),
  );
}

function callsOf(cmd: string): Record<string, unknown>[] {
  return invoke.mock.calls.filter(([name]) => name === cmd).map(([, args]) => args);
}

const JSON_TEXT = '{"mcpServers":{"fs":{"command":"npx"},"gh":{"command":"gh-mcp"}}}';

const PREVIEW: McpImportPreview = {
  errors: [],
  items: [
    {
      originalName: "fs",
      name: "fs",
      renamed: false,
      conflict: false,
      draft: { name: "fs", command: "npx", args: ["-y", "server-fs"] },
      secretKeys: ["API_TOKEN"],
      warnings: [],
      unsupported: ["oauth"],
    },
    {
      originalName: "gh",
      name: "gh-2",
      renamed: true,
      conflict: true,
      draft: { name: "gh-2", command: "gh-mcp" },
      secretKeys: [],
      warnings: [],
      unsupported: [],
    },
  ],
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invoke.mockReset();
});

describe("McpAddDialog", () => {
  it("默认打开粘贴 JSON 页，切换条 JSON 在前、表单在后", () => {
    render(<McpAddDialog onClose={vi.fn()} onAdded={vi.fn()} />);
    const modes = screen.getByRole("radiogroup", { name: "添加方式" });
    const labels = Array.from(modes.querySelectorAll("[role=radio]")).map(
      (radio) => radio.textContent,
    );
    expect(labels).toEqual(["粘贴 JSON", "表单"]);
    expect(screen.getByRole("radio", { name: "粘贴 JSON" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByLabelText("配置 JSON 或安装链接")).toBeTruthy();
    expect(screen.queryByLabelText("名称")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "表单" }));
    expect(screen.getByLabelText("名称")).toBeTruthy();
  });

  it("粘贴 JSON → 预览（密钥只给名字、重名、不支持字段）→ 勾选导入 → 停用由宿主落库，不再补关", async () => {
    route({
      [CMD.MCP_PREVIEW_IMPORT]: () => PREVIEW,
      [CMD.MCP_COMMIT_IMPORT]: () => [summary({ id: "srv-gh", name: "gh-2", enabled: false })],
    });
    const onAdded = vi.fn();
    render(<McpAddDialog onClose={vi.fn()} onAdded={onAdded} />);
    fireEvent.click(screen.getByRole("radio", { name: "粘贴 JSON" }));
    fireEvent.change(screen.getByLabelText("配置 JSON 或安装链接"), {
      target: { value: JSON_TEXT },
    });
    fireEvent.click(screen.getByRole("button", { name: "解析预览" }));

    const items = await screen.findAllByTestId("mcp-import-item");
    expect(items).toHaveLength(2);
    expect(callsOf(CMD.MCP_PREVIEW_IMPORT)[0]).toEqual({ text: JSON_TEXT, scopeToken: "scope-1" });
    expect(screen.getByText("API_TOKEN")).toBeTruthy();
    expect(items[0].textContent).toContain("oauth");
    expect(items[1].textContent).toContain("原名 gh");

    fireEvent.click(screen.getByRole("checkbox", { name: "导入 fs" }));
    fireEvent.click(screen.getByRole("button", { name: "导入 1 个" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(callsOf(CMD.MCP_COMMIT_IMPORT)[0]).toEqual({
      text: JSON_TEXT,
      names: ["gh-2"],
      scopeToken: "scope-1",
    });
    expect(callsOf(CMD.MCP_SET_ENABLED)).toEqual([]);
  });

  it("全选导入时 names 传 null", async () => {
    route({
      [CMD.MCP_PREVIEW_IMPORT]: () => PREVIEW,
      [CMD.MCP_COMMIT_IMPORT]: () => [],
    });
    const onAdded = vi.fn();
    render(<McpAddDialog onClose={vi.fn()} onAdded={onAdded} />);
    fireEvent.click(screen.getByRole("radio", { name: "粘贴 JSON" }));
    fireEvent.change(screen.getByLabelText("配置 JSON 或安装链接"), {
      target: { value: JSON_TEXT },
    });
    fireEvent.click(screen.getByRole("button", { name: "解析预览" }));
    fireEvent.click(await screen.findByRole("button", { name: "导入 2 个" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(callsOf(CMD.MCP_COMMIT_IMPORT)[0].names).toBeNull();
  });
});

describe("McpTrustCardDialog", () => {
  it("展示完整命令与环境变量名，启用时带上卡片指纹并打开开关", async () => {
    route({
      [CMD.MCP_GET_SERVER]: () => detail({ enabled: false }),
      [CMD.MCP_TRUST_SERVER]: () => summary(),
      [CMD.MCP_SET_ENABLED]: () => summary(),
    });
    const onEnabled = vi.fn();
    render(<McpTrustCardDialog serverId="srv-fs" onClose={vi.fn()} onEnabled={onEnabled} />);
    const command = await screen.findByTestId("mcp-trust-command");
    expect(command.textContent).toContain("@modelcontextprotocol/server-filesystem@1.0.0");
    expect(screen.getByText("API_TOKEN")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "启用" }));
    await waitFor(() => expect(onEnabled).toHaveBeenCalled());
    expect(callsOf(CMD.MCP_TRUST_SERVER)[0]).toEqual({
      serverId: "srv-fs",
      expectedFingerprint: "fp-new",
      scopeToken: "scope-1",
    });
    expect(callsOf(CMD.MCP_SET_ENABLED)[0]).toMatchObject({ enabled: true });
  });

  it("配置有问题时禁用「启用」，并高亮危险模式", async () => {
    route({
      [CMD.MCP_GET_SERVER]: () =>
        detail({
          card: {
            problems: ["command 不存在"],
            dangers: [{ kind: "npx_unpinned", detail: "npx -y pkg" }],
          },
        }),
    });
    render(<McpTrustCardDialog serverId="srv-fs" onClose={vi.fn()} onEnabled={vi.fn()} />);
    expect(await screen.findByTestId("mcp-trust-dangers")).toBeTruthy();
    expect(screen.getByText("command 不存在")).toBeTruthy();
    expect(screen.getByRole("button", { name: "启用" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("McpSecretsTab", () => {
  it("只显示已保存 / 未保存，值不回显；保存走两栏命令，输入框立即清空", async () => {
    const secretValue = "sk-very-secret-value";
    let set = false;
    const status = () => [
      { key: "API_TOKEN", name: "API_TOKEN", kind: "env_secret", source: "imported", set },
    ];
    route({
      [CMD.MCP_SECRET_STATUS]: status,
      [CMD.MCP_SAVE_CREDENTIALS]: () => {
        set = true;
        return status();
      },
    });
    const { container } = render(<McpSecretsTab serverId="srv-fs" onChanged={vi.fn()} />);
    expect(await screen.findByText("未保存")).toBeTruthy();
    expect(screen.getByText("从配置导入（已移入系统钥匙串）")).toBeTruthy();
    const input = screen.getByLabelText<HTMLInputElement>("API_TOKEN 的密钥");
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: secretValue } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(input.value).toBe("");
    expect(await screen.findByText("已保存")).toBeTruthy();
    expect(callsOf(CMD.MCP_SAVE_CREDENTIALS)[0]).toEqual({
      serverId: "srv-fs",
      rows: [{ key: "API_TOKEN", name: "API_TOKEN", kind: "env_secret", value: secretValue }],
      removed: [],
      scopeToken: "scope-1",
    });
    expect(callsOf(CMD.MCP_SET_SECRET)).toEqual([]);
    expect(container.innerHTML).not.toContain(secretValue);
  });
});
