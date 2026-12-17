import { render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpToolView } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { CommandError } from "../../../platform/invoke";
import { detail } from "./__fixtures__/mcpFixtures";
import { McpToolsTab } from "./McpToolsTab";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));

const TOOL: McpToolView = {
  name: "look",
  canonicalName: "mcp__fs__look",
  title: null,
  description: "预览",
  annotations: {},
  state: "accepted",
  approvalState: "ask",
  enabled: true,
  previous: null,
  current: {},
};

/** 没有快照时 refresh=false 读到空列表，refresh=true（启动并拉目录）才有工具。 */
function mockTools() {
  invoke.mockImplementation((cmd: string, args?: { refresh?: boolean }) =>
    Promise.resolve(cmd === CMD.MCP_LIST_TOOLS ? (args?.refresh ? [TOOL] : []) : undefined),
  );
}

const refreshCalls = () =>
  invoke.mock.calls.filter(
    ([cmd, args]) => cmd === CMD.MCP_LIST_TOOLS && (args as { refresh: boolean }).refresh,
  ).length;

describe("McpToolsTab 刚信任时自动获取工具", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    mockTools();
  });

  it("可用的服务器没有快照时自动连一次，拿到工具后列出来", async () => {
    render(<McpToolsTab detail={detail()} catalogTick={0} onChanged={vi.fn()} />);
    expect(await screen.findByText("look")).toBeTruthy();
    expect(refreshCalls()).toBe(1);
    expect(screen.queryByTestId("mcp-tools-connecting")).toBeNull();
    expect(screen.queryByText(/还没有工具/)).toBeNull();
  });

  it("目录变化重读后仍为空也不再反复拉起进程", async () => {
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === CMD.MCP_LIST_TOOLS ? [] : undefined),
    );
    const { rerender } = render(
      <McpToolsTab detail={detail()} catalogTick={0} onChanged={vi.fn()} />,
    );
    await waitFor(() => expect(refreshCalls()).toBe(1));
    rerender(<McpToolsTab detail={detail()} catalogTick={1} onChanged={vi.fn()} />);
    expect(await screen.findByText(/还没有工具/)).toBeTruthy();
    expect(refreshCalls()).toBe(1);
  });

  it("审批状态后写清规则来源：没声明只读的工具也由服务器级规则放行", async () => {
    const serverRule = {
      id: "r1",
      serverId: detail().record.id,
      serverName: "fs",
      pattern: "mcp__fs__*",
      kind: "allow",
      paused: false,
      createdAtMs: 1,
    };
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === CMD.MCP_LIST_TOOLS
          ? [{ ...TOOL, approvalState: "always" }]
          : cmd === CMD.MCP_LIST_RULES
            ? [serverRule]
            : undefined,
      ),
    );
    render(<McpToolsTab detail={detail()} catalogTick={0} onChanged={vi.fn()} />);
    expect(await screen.findByText("按连接器放行")).toBeTruthy();
    expect(screen.queryByText(/不覆盖/)).toBeNull();
  });

  it("已标故障时显示本地化文案，不回显宿主的英文说明", async () => {
    const hostMessage = "MCP server failed repeatedly; reconnect it in Settings";
    invoke.mockImplementation((cmd: string) =>
      cmd === CMD.MCP_LIST_TOOLS
        ? Promise.reject(
            new CommandError({
              code: "LOCAL_MCP_SERVER_FAULTED",
              message: hostMessage,
              retryable: false,
            }),
          )
        : Promise.resolve(undefined),
    );
    render(<McpToolsTab detail={detail()} catalogTick={0} onChanged={vi.fn()} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("连接器连续失败已标为故障");
    expect(screen.queryByText(new RegExp(hostMessage))).toBeNull();
  });

  it("没有对应文案的错误码退回宿主说明", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === CMD.MCP_LIST_TOOLS
        ? Promise.reject(
            new CommandError({ code: "SOME_OTHER_CODE", message: "raw reason", retryable: false }),
          )
        : Promise.resolve(undefined),
    );
    render(<McpToolsTab detail={detail()} catalogTick={0} onChanged={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("raw reason");
  });

  it("还没信任的服务器不自动启动", async () => {
    render(
      <McpToolsTab
        detail={detail({ summary: { status: "untrusted" } })}
        catalogTick={0}
        onChanged={vi.fn()}
      />,
    );
    expect(await screen.findByText(/还没有工具/)).toBeTruthy();
    expect(refreshCalls()).toBe(0);
  });
});
