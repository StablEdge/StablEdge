import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpImportPreview } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { detail } from "./__fixtures__/mcpFixtures";
import { McpAddDialog } from "./McpAddDialog";
import { McpImportPreviewList } from "./McpImportPreviewList";
import { McpTrustCardDialog } from "./McpTrustCardDialog";
import { EMPTY_ADD_FORM, formIsComplete, formToImportText } from "./mcpDraftText";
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

const SSE_LABEL = "HTTP+SSE（旧版）";
const SSE_URL = "https://old.example.com/sse";
const EMPTY_PREVIEW: McpImportPreview = { errors: [], items: [] };

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handlers[cmd]?.(args)),
  );
}

function callsOf(cmd: string): Record<string, unknown>[] {
  return invoke.mock.calls.filter(([name]) => name === cmd).map(([, args]) => args);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invoke.mockReset();
});

describe("formToImportText（HTTP+SSE）", () => {
  it("sse 表单写 type: sse，与 http 一样带请求头和扩展字段", () => {
    const form = {
      ...EMPTY_ADD_FORM,
      name: "old",
      transport: "sse" as const,
      url: ` ${SSE_URL} `,
      credentials: [
        row({ name: "Authorization", kind: "bearer", value: " tok-1 " }),
        row({ name: "X-Api-Key", kind: "api_key", value: "k-1" }),
      ],
      noSystemProxy: true,
    };
    expect(formIsComplete(form)).toBe(true);
    expect(JSON.parse(formToImportText(form))).toEqual({
      mcpServers: {
        old: {
          type: "sse",
          url: SSE_URL,
          headers: { Authorization: "Bearer tok-1", "X-Api-Key": "k-1" },
          stabledge: {
            noSystemProxy: true,
            credentials: {
              "header:authorization": { kind: "bearer", source: "manual" },
              "header:x-api-key": { kind: "api_key", source: "manual" },
            },
          },
        },
      },
    });
    expect(formIsComplete({ ...form, url: " " })).toBe(false);
  });
});

describe("McpAddDialog（传输下拉）", () => {
  it("有三种传输；选 HTTP+SSE（旧版）显示远程字段并按 sse 提交", async () => {
    route({ [CMD.MCP_PREVIEW_IMPORT]: () => EMPTY_PREVIEW });
    render(<McpAddDialog onClose={vi.fn()} onAdded={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "表单" }));
    const transports = screen.getByRole("radiogroup", { name: "连接方式" });
    const radios = Array.from(transports.querySelectorAll("[role=radio]")).map(
      (radio) => radio.textContent,
    );
    expect(radios).toEqual(["本机程序", "远程 HTTP", SSE_LABEL]);
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "old" } });
    fireEvent.click(screen.getByRole("radio", { name: SSE_LABEL }));
    expect(screen.queryByLabelText("命令")).toBeNull();
    fireEvent.change(screen.getByLabelText("地址"), { target: { value: SSE_URL } });
    fireEvent.click(screen.getByRole("button", { name: "解析预览" }));
    await waitFor(() => expect(callsOf(CMD.MCP_PREVIEW_IMPORT)).toHaveLength(1));
    const sent = JSON.parse(String(callsOf(CMD.MCP_PREVIEW_IMPORT)[0].text));
    expect(sent.mcpServers.old.type).toBe("sse");
    expect(sent.mcpServers.old.url).toBe(SSE_URL);
  });

  it("选 HTTP+SSE（旧版）也显示两栏凭据行：首行默认 Bearer，按请求头提交", async () => {
    route({ [CMD.MCP_PREVIEW_IMPORT]: () => EMPTY_PREVIEW });
    render(<McpAddDialog onClose={vi.fn()} onAdded={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "表单" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "old" } });
    fireEvent.click(screen.getByRole("radio", { name: SSE_LABEL }));
    fireEvent.change(screen.getByLabelText("地址"), { target: { value: SSE_URL } });
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    const bearer = screen.getByLabelText<HTMLInputElement>("Authorization 的密钥");
    expect(bearer.type).toBe("password");
    expect(screen.getByLabelText<HTMLSelectElement>("Authorization 的类型").value).toBe("bearer");
    fireEvent.change(bearer, { target: { value: "tok-sse" } });
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    const names = screen.getAllByLabelText<HTMLInputElement>("凭据名称");
    fireEvent.change(names[1], { target: { value: "X-Api-Key" } });
    fireEvent.change(screen.getByLabelText("X-Api-Key 的密钥"), { target: { value: "k-sse" } });
    fireEvent.click(screen.getByRole("button", { name: "解析预览" }));
    await waitFor(() => expect(callsOf(CMD.MCP_PREVIEW_IMPORT)).toHaveLength(1));
    const sent = JSON.parse(String(callsOf(CMD.MCP_PREVIEW_IMPORT)[0].text));
    expect(sent.mcpServers.old.type).toBe("sse");
    expect(sent.mcpServers.old.headers).toEqual({
      Authorization: "Bearer tok-sse",
      "X-Api-Key": "k-sse",
    });
    expect(sent.mcpServers.old.stabledge).toEqual({
      credentials: {
        "header:authorization": { kind: "bearer", source: "manual" },
        "header:x-api-key": { kind: "header", source: "manual" },
      },
    });
  });
});

describe("McpTrustCardDialog（HTTP+SSE）", () => {
  it("传输显示为 HTTP+SSE（旧版），并显示经系统代理的 DNS 风险项", async () => {
    route({
      [CMD.MCP_GET_SERVER]: () =>
        detail({
          card: {
            transport: "sse",
            resolvedCommand: null,
            args: [],
            envNames: [],
            url: SSE_URL,
            headerNames: ["Authorization"],
            warningKey: "mcp.trust.warning.remote",
            dangers: [{ kind: "remote_proxy_dns_unfiltered", detail: "old.example.com" }],
          },
        }),
    });
    render(<McpTrustCardDialog serverId="srv-fs" onClose={vi.fn()} onEnabled={vi.fn()} />);
    expect((await screen.findByTestId("mcp-trust-url")).textContent).toBe(SSE_URL);
    expect(screen.getByText(SSE_LABEL)).toBeTruthy();
    const dangers = screen.getByTestId("mcp-trust-dangers").textContent ?? "";
    expect(dangers).toContain("经系统代理连接时，内网/回环地址过滤只对 URL 本身生效");
  });
});

describe("McpImportPreviewList（HTTP+SSE）", () => {
  it("sse 条目显示传输名与 URL，不进不支持列表", () => {
    const preview: McpImportPreview = {
      errors: [],
      items: [
        {
          originalName: "old",
          name: "old",
          renamed: false,
          conflict: false,
          draft: { name: "old", transport: "sse", url: SSE_URL },
          secretKeys: [],
          warnings: [],
          unsupported: [],
        },
      ],
    };
    render(<McpImportPreviewList preview={preview} selected={new Set()} onToggle={vi.fn()} />);
    const item = screen.getByTestId("mcp-import-item").textContent ?? "";
    expect(item).toContain(SSE_LABEL);
    expect(item).toContain(SSE_URL);
  });
});
