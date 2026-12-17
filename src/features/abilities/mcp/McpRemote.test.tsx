import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpImportPreview } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { detail } from "./__fixtures__/mcpFixtures";
import { McpAddDialog } from "./McpAddDialog";
import { McpImportPreviewList } from "./McpImportPreviewList";
import { McpSecretsTab } from "./McpSecretsTab";
import { McpTrustCardDialog } from "./McpTrustCardDialog";
import { EMPTY_ADD_FORM, formToImportText } from "./mcpDraftText";
import type { McpCredentialRow } from "./mcpCredentialModel";

function row(fields: Pick<McpCredentialRow, "name" | "kind" | "value">): McpCredentialRow {
  return {
    id: fields.name,
    key: null,
    set: false,
    source: "manual",
    certPath: "",
    keyPath: "",
    ...fields,
  };
}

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

const EMPTY_PREVIEW: McpImportPreview = { errors: [], items: [] };

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invoke.mockReset();
});

describe("formToImportText（远程）", () => {
  it("Bearer 行组装成 Authorization 请求头，类型与开关写进 stabledge 扩展字段", () => {
    const text = formToImportText({
      ...EMPTY_ADD_FORM,
      name: "api",
      transport: "http",
      url: " https://mcp.example.com/mcp ",
      credentials: [
        row({ name: "Authorization", kind: "bearer", value: " tok-1 " }),
        row({ name: "X-Api-Key", kind: "api_key", value: "k-1" }),
        row({ name: "X-Empty", kind: "header", value: "" }),
      ],
      noSystemProxy: true,
      allowPrivateNetwork: true,
    });
    expect(JSON.parse(text)).toEqual({
      mcpServers: {
        api: {
          type: "http",
          url: "https://mcp.example.com/mcp",
          headers: { Authorization: "Bearer tok-1", "X-Api-Key": "k-1" },
          stabledge: {
            noSystemProxy: true,
            allowPrivateNetwork: true,
            credentials: {
              "header:authorization": { kind: "bearer", source: "manual" },
              "header:x-api-key": { kind: "api_key", source: "manual" },
            },
          },
        },
      },
    });
  });

  it("本地环境变量密钥并入 env，元数据按 env 键记", () => {
    const text = formToImportText({
      ...EMPTY_ADD_FORM,
      name: "fs",
      command: "npx",
      env: "LOG=1",
      credentials: [row({ name: "API_TOKEN", kind: "env_secret", value: "s-1" })],
    });
    const server = JSON.parse(text).mcpServers.fs;
    expect(server.env).toEqual({ LOG: "1", API_TOKEN: "s-1" });
    expect(server.stabledge).toEqual({
      credentials: { API_TOKEN: { kind: "env_secret", source: "manual" } },
    });
  });

  it("开关都关时不写 stabledge 字段", () => {
    const text = formToImportText({
      ...EMPTY_ADD_FORM,
      name: "api",
      transport: "http",
      url: "https://mcp.example.com/mcp",
    });
    expect(JSON.parse(text).mcpServers.api).not.toHaveProperty("stabledge");
  });
});

describe("McpAddDialog（远程表单）", () => {
  it("两栏凭据：首行默认 Bearer 只填令牌，第二行自定义请求头；值用密码框只进导入文本", async () => {
    route({ [CMD.MCP_PREVIEW_IMPORT]: () => EMPTY_PREVIEW });
    const { container } = render(<McpAddDialog onClose={vi.fn()} onAdded={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "表单" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "api" } });
    fireEvent.click(screen.getByRole("radio", { name: "远程 HTTP" }));
    expect(container.textContent).not.toContain("暂未开放");
    fireEvent.change(screen.getByLabelText("地址"), {
      target: { value: "https://mcp.example.com/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    const bearer = screen.getByLabelText<HTMLInputElement>("Authorization 的密钥");
    expect(bearer.type).toBe("password");
    expect(screen.getByLabelText<HTMLSelectElement>("Authorization 的类型").value).toBe("bearer");
    fireEvent.change(bearer, { target: { value: "tok-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    const names = screen.getAllByLabelText<HTMLInputElement>("凭据名称");
    expect(names[0].disabled).toBe(true);
    fireEvent.change(names[1], { target: { value: "X-Api-Key" } });
    const value = screen.getByLabelText<HTMLInputElement>("X-Api-Key 的密钥");
    expect(value.type).toBe("password");
    fireEvent.change(value, { target: { value: "k-secret" } });
    fireEvent.click(screen.getByRole("switch", { name: "允许访问内网地址" }));
    fireEvent.click(screen.getByRole("button", { name: "解析预览" }));
    await waitFor(() => expect(callsOf(CMD.MCP_PREVIEW_IMPORT)).toHaveLength(1));
    const sent = JSON.parse(String(callsOf(CMD.MCP_PREVIEW_IMPORT)[0].text));
    expect(sent.mcpServers.api.headers).toEqual({
      "X-Api-Key": "k-secret",
      Authorization: "Bearer tok-secret",
    });
    expect(sent.mcpServers.api.stabledge).toEqual({
      allowPrivateNetwork: true,
      credentials: {
        "header:authorization": { kind: "bearer", source: "manual" },
        "header:x-api-key": { kind: "header", source: "manual" },
      },
    });
  });
});

describe("McpTrustCardDialog（远程）", () => {
  it("显示完整 URL、请求头名、开关与风险项；勾选内网时给强警告", async () => {
    const url = "http://localhost:8931/mcp?team=a";
    route({
      [CMD.MCP_GET_SERVER]: () =>
        detail({
          card: {
            transport: "http",
            resolvedCommand: null,
            args: [],
            envNames: [],
            url,
            headerNames: ["Authorization", "X-Api-Key"],
            allowPrivateNetwork: true,
            warningKey: "mcp.trust.warning.remote",
            dangers: [
              { kind: "remote_http_loopback", detail: "localhost" },
              { kind: "remote_private_network", detail: "localhost" },
            ],
          },
        }),
    });
    render(<McpTrustCardDialog serverId="srv-fs" onClose={vi.fn()} onEnabled={vi.fn()} />);
    expect((await screen.findByTestId("mcp-trust-url")).textContent).toBe(url);
    expect(screen.getByTestId("mcp-trust-headers").textContent).toBe("Authorization, X-Api-Key");
    expect(screen.getByTestId("mcp-trust-private-network")).toBeTruthy();
    expect(screen.queryByTestId("mcp-trust-command")).toBeNull();
    const dangers = screen.getByTestId("mcp-trust-dangers").textContent ?? "";
    expect(dangers).toContain("用未加密的 http 访问本机地址");
    expect(dangers).toContain("可以访问内网 / 私网地址");
    expect(screen.getByText(/工具调用及其参数发送到这个远程地址/)).toBeTruthy();
  });
});

describe("McpImportPreviewList（远程）", () => {
  it("远程条目显示 URL、请求头名与开关，不显示值", () => {
    const preview: McpImportPreview = {
      errors: [],
      items: [
        {
          originalName: "api",
          name: "api",
          renamed: false,
          conflict: false,
          draft: {
            name: "api",
            transport: "http",
            url: "https://mcp.example.com/mcp",
            headers: { Authorization: "${secret:mcp/api/header:authorization}" },
            noSystemProxy: true,
            allowPrivateNetwork: true,
          },
          secretKeys: ["header:authorization"],
          warnings: [],
          unsupported: [],
        },
      ],
    };
    render(<McpImportPreviewList preview={preview} selected={new Set()} onToggle={vi.fn()} />);
    const item = screen.getByTestId("mcp-import-item").textContent ?? "";
    expect(item).toContain("https://mcp.example.com/mcp");
    expect(item).toContain("请求头：Authorization");
    expect(item).toContain("不使用系统代理");
    expect(item).toContain("允许访问内网地址");
    expect(item).toContain("header:authorization");
  });
});

describe("McpSecretsTab（请求头密钥）", () => {
  it("请求头条目按名称、类型、来源与已保存 / 未保存展示，已保存只给占位", async () => {
    route({
      [CMD.MCP_SECRET_STATUS]: () => [
        {
          key: "header:authorization",
          name: "Authorization",
          kind: "bearer",
          source: "unknown",
          set: true,
        },
        {
          key: "header:x-api-key",
          name: "X-Api-Key",
          kind: "api_key",
          source: "manual",
          set: false,
        },
      ],
    });
    render(<McpSecretsTab serverId="srv-api" transport="http" onChanged={vi.fn()} />);
    const auth = await screen.findByLabelText<HTMLInputElement>("Authorization 的密钥");
    expect(auth.value).toBe("");
    expect(auth.placeholder).toBe("已保存（重新填写即覆盖）");
    expect(screen.getByLabelText<HTMLSelectElement>("Authorization 的类型").value).toBe("bearer");
    expect(screen.getByLabelText<HTMLSelectElement>("X-Api-Key 的类型").value).toBe("api_key");
    expect(screen.getByText("未知（升级前保存）")).toBeTruthy();
    expect(screen.getByText("手动填写（存于系统钥匙串）")).toBeTruthy();
    expect(screen.getByText("已保存")).toBeTruthy();
    expect(screen.getByText("未保存")).toBeTruthy();
  });

  it("删除已保存条目：保存时把键放进 removed 并提示需重新确认", async () => {
    route({
      [CMD.MCP_SECRET_STATUS]: () => [
        {
          key: "header:x-api-key",
          name: "X-Api-Key",
          kind: "header",
          source: "imported",
          set: true,
        },
      ],
      [CMD.MCP_SAVE_CREDENTIALS]: () => [],
    });
    render(<McpSecretsTab serverId="srv-api" transport="http" onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "删除 X-Api-Key" }));
    expect(screen.getByText(/连接器需要重新确认/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(callsOf(CMD.MCP_SAVE_CREDENTIALS)).toHaveLength(1));
    expect(callsOf(CMD.MCP_SAVE_CREDENTIALS)[0]).toMatchObject({
      rows: [],
      removed: ["header:x-api-key"],
    });
  });
});
