import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { detail, summary } from "./__fixtures__/mcpFixtures";
import { TEST_ID_CARD_TOOLS_CONNECTING } from "./constantsList";
import { McpLoadedSection } from "./McpLoadedSection";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
  captureAccountScopeToken: () => null,
}));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

/** 启用前：停用、从没同步过（没有快照）。 */
const neverSynced = summary({ enabled: false, status: "disabled", toolCount: 0 });

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handlers[cmd]?.(args)),
  );
}

const callsOf = (cmd: string) => invoke.mock.calls.filter(([name]) => name === cmd);

describe("「已装载 › 全部」MCP 区块：确认卡与启用后预热", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
  });

  it("待信任的卡片照列：详情里「查看并启用」弹确认卡，启用后按指纹信任并重读列表", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary({ status: "untrusted" })],
      [CMD.MCP_GET_SERVER]: () => detail({ summary: { status: "untrusted" } }),
      [CMD.MCP_TRUST_SERVER]: () => summary(),
    });
    render(<McpLoadedSection />);
    const section = await screen.findByTestId("mcp-loaded-section");
    expect(within(section).getByText("待信任")).toBeTruthy();
    fireEvent.click(within(section).getByRole("button", { name: "fs" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看并启用" }));
    await screen.findByTestId("mcp-trust-command");
    fireEvent.click(screen.getByRole("button", { name: "启用" }));
    await waitFor(() => expect(callsOf(CMD.MCP_TRUST_SERVER)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("mcp-trust-command")).toBeNull());
    expect(callsOf(CMD.MCP_TRUST_SERVER)[0][1]).toMatchObject({
      serverId: "srv-fs",
      expectedFingerprint: "fp-new",
    });
    await waitFor(() => expect(callsOf(CMD.MCP_LIST_SERVERS).length).toBeGreaterThan(1));
    // 已有工具快照：不重复拉起进程。
    expect(callsOf(CMD.MCP_LIST_TOOLS)).toHaveLength(0);
  });

  it("停用的卡片开关直接启用：后台 listTools(id, true) 一次，返回前卡片显示正在连接", async () => {
    const pending = { finish: (): void => undefined };
    route({
      [CMD.MCP_LIST_SERVERS]: () => [neverSynced],
      [CMD.MCP_GET_SERVER]: () => detail({ enabled: false, trustedFingerprint: "fp-new" }),
      [CMD.MCP_SET_ENABLED]: () => summary(),
      [CMD.MCP_LIST_TOOLS]: () =>
        new Promise<unknown[]>((resolve) => {
          pending.finish = () => resolve([]);
        }),
    });
    render(<McpLoadedSection />);
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() => expect(callsOf(CMD.MCP_LIST_TOOLS)).toHaveLength(1));
    expect(callsOf(CMD.MCP_LIST_TOOLS)[0][1]).toEqual({ serverId: "srv-fs", refresh: true });
    expect(await screen.findByTestId(TEST_ID_CARD_TOOLS_CONNECTING)).toBeTruthy();
    await act(async () => pending.finish());
    await waitFor(() => expect(screen.queryByTestId(TEST_ID_CARD_TOOLS_CONNECTING)).toBeNull());
  });

  it("没信任过：开关先弹确认卡，确认启用后同样后台预热；预热失败不弹错误", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [neverSynced],
      [CMD.MCP_GET_SERVER]: () => detail({ enabled: false }),
      [CMD.MCP_TRUST_SERVER]: () => summary(),
      [CMD.MCP_SET_ENABLED]: () => summary(),
      [CMD.MCP_LIST_TOOLS]: () => Promise.reject(new Error("spawn failed")),
    });
    render(<McpLoadedSection />);
    fireEvent.click(await screen.findByRole("switch"));
    await screen.findByTestId("mcp-trust-command");
    fireEvent.click(screen.getByRole("button", { name: "启用" }));
    await waitFor(() => expect(callsOf(CMD.MCP_LIST_TOOLS)).toHaveLength(1));
    expect(callsOf(CMD.MCP_LIST_TOOLS)[0][1]).toEqual({ serverId: "srv-fs", refresh: true });
    await waitFor(() => expect(screen.queryByTestId(TEST_ID_CARD_TOOLS_CONNECTING)).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
