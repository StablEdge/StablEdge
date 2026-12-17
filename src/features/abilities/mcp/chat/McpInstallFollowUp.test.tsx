import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpToolView } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { ToolPermissionCard } from "../../../../components/Chat/chatCards/ToolPermissionCard";
import { detail, summary } from "../__fixtures__/mcpFixtures";
import { useMcpFocusRequestStore } from "../mcpFocusRequestStore";
import { pickInstalledServer } from "./useInstallFollowUp";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));
vi.mock("../../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
  captureAccountScopeToken: () => null,
}));
vi.mock("../../../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  // 依赖链会带进 AuthManagerRuntime，它在构造时订阅 UI 事件。
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

const INSTALL_INPUT = {
  subject: "mcp",
  preview_token: "tok-1",
  items: [{ name: "fs", command: "npx", args: ["-y"], env_names: [], source: "config", risk: [] }],
};

const TOOL: McpToolView = {
  name: "look",
  canonicalName: "mcp__fs__look",
  title: null,
  description: null,
  annotations: {},
  state: "accepted",
  approvalState: "ask",
  enabled: true,
  previous: null,
  current: {},
};

const NEW_SERVER = { status: "disabled" as const, enabled: false, toolCount: 0 };

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handlers[cmd]?.(args)),
  );
}

function renderApproved(status: "approved" | "denied" = "approved", kind = "ability_install") {
  render(
    <ToolPermissionCard
      approvalId="a1"
      toolName="mcp_install"
      toolInput={INSTALL_INPUT}
      status={status}
      kind={kind}
      onApprove={vi.fn()}
    />,
  );
}

const called = (cmd: string) => invoke.mock.calls.filter(([name]) => name === cmd);

describe("安装 MCP 卡批准后：信任并启用", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    useMcpFocusRequestStore.setState({ request: null });
  });

  // 统一卡片 S4（用户 11-17 定）：安装 MCP 批准后留结局行，默认展开显示信任并启用。
  it("批准后结局行默认展开：状态变已允许，接着给信任并启用", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary(NEW_SERVER)],
      [CMD.MCP_GET_SERVER]: () => detail({ summary: NEW_SERVER, enabled: false }),
    });
    renderApproved();
    expect(screen.getByTestId("install-approved-card")).toBeTruthy();
    const outcome = screen.getByTestId("tool-permission-outcome");
    expect(outcome).toHaveTextContent("安装 MCP 连接器");
    expect(outcome).toHaveTextContent("已允许");
    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "批准安装" })).toBeNull();
    expect(await screen.findByText("下一步：信任并启用 fs")).toBeTruthy();
    expect(await screen.findByTestId("mcp-trust-command")).toBeTruthy();
  });

  it("点信任并启用：按卡上指纹信任、打开开关，再启动拉工具", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary(NEW_SERVER)],
      [CMD.MCP_GET_SERVER]: () => detail({ summary: NEW_SERVER, enabled: false }),
      [CMD.MCP_LIST_TOOLS]: () => [TOOL],
    });
    renderApproved();
    await screen.findByTestId("mcp-trust-command");
    fireEvent.click(screen.getByRole("button", { name: "信任并启用" }));
    await waitFor(() => expect(called(CMD.MCP_LIST_TOOLS)).toHaveLength(1));
    expect(called(CMD.MCP_TRUST_SERVER)[0][1]).toMatchObject({
      serverId: "srv-fs",
      expectedFingerprint: "fp-new",
    });
    expect(called(CMD.MCP_SET_ENABLED)[0][1]).toMatchObject({ enabled: true });
    expect(called(CMD.MCP_LIST_TOOLS)[0][1]).toMatchObject({ refresh: true });
    expect(await screen.findByText("下一步：选择免确认的工具")).toBeTruthy();
  });

  it("以后再说：收起下一步，什么都不改", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary(NEW_SERVER)],
      [CMD.MCP_GET_SERVER]: () => detail({ summary: NEW_SERVER, enabled: false }),
    });
    renderApproved();
    fireEvent.click(await screen.findByRole("button", { name: "以后再说" }));
    expect(screen.queryByTestId("mcp-install-follow-up")).toBeNull();
    expect(called(CMD.MCP_TRUST_SERVER)).toHaveLength(0);
    // 下一步没事可做了，结局行自动收起。
    await waitFor(() => expect(screen.getByRole("button", { expanded: false })).toBeTruthy());
    expect(screen.queryByTestId("install-approved-card")).toBeNull();
  });

  it("自动收起只一次：用户再展开就保持展开", async () => {
    route({ [CMD.MCP_LIST_SERVERS]: () => [summary()] });
    renderApproved();
    const row = await screen.findByRole("button", { expanded: false });
    fireEvent.click(row);
    await waitFor(() => expect(called(CMD.MCP_LIST_SERVERS).length).toBeGreaterThan(0));
    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
    expect(screen.getByTestId("install-approved-card")).toBeTruthy();
  });

  it("在能力中心打开：跳到这个服务器", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary(NEW_SERVER)],
      [CMD.MCP_GET_SERVER]: () => detail({ summary: NEW_SERVER, enabled: false }),
    });
    renderApproved();
    fireEvent.click(await screen.findByRole("button", { name: "在能力中心打开" }));
    expect(useMcpFocusRequestStore.getState().request?.serverName).toBe("fs");
  });

  it("打开历史时服务器早已信任：不再给下一步，结局行收成一行", async () => {
    route({ [CMD.MCP_LIST_SERVERS]: () => [summary()] });
    renderApproved();
    await waitFor(() => expect(called(CMD.MCP_LIST_SERVERS)).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { expanded: false })).toBeTruthy());
    expect(screen.queryByTestId("install-approved-card")).toBeNull();
    expect(screen.queryByTestId("mcp-install-follow-up")).toBeNull();
    expect(screen.getByTestId("tool-permission-outcome")).toHaveTextContent("fs");
  });

  it("拒绝的安装卡只留一行已拒绝，默认收起、没有下一步", () => {
    route({});
    renderApproved("denied");
    expect(screen.queryByTestId("install-approved-card")).toBeNull();
    expect(screen.getByTestId("tool-permission-outcome")).toHaveTextContent("已拒绝");
    expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
  });

  it("同名服务器优先取还没信任的那个", () => {
    const trusted = summary({ id: "old" });
    const fresh = summary({ id: "new", ...NEW_SERVER });
    expect(pickInstalledServer([trusted, fresh], "fs")?.id).toBe("new");
    expect(pickInstalledServer([trusted], "fs")?.id).toBe("old");
    expect(pickInstalledServer([trusted], "gh")).toBeNull();
  });
});
