import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { detail, summary } from "./__fixtures__/mcpFixtures";
import { PREF_KEY_MCP_SAFETY_SEEN, PREF_VALUE_SEEN } from "./constants";
import { TEST_ID_CARD_TOOLS_CONNECTING } from "./constantsList";
import { McpSection } from "./McpSection";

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

/** 启用前：停用、从没同步过（没有快照）。 */
const neverSynced = summary({ enabled: false, status: "disabled", toolCount: 0 });

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handlers[cmd]?.(args)),
  );
}

const listToolsCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === CMD.MCP_LIST_TOOLS);

describe("McpSection 启用后后台预热", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    useUiPreferences.setState({ values: { [PREF_KEY_MCP_SAFETY_SEEN]: PREF_VALUE_SEEN } });
  });

  it("开关直接启用：后台 listTools(id, true) 一次，返回前卡片显示正在连接", async () => {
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
    render(<McpSection />);
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() => expect(listToolsCalls()).toHaveLength(1));
    expect(listToolsCalls()[0][1]).toEqual({ serverId: "srv-fs", refresh: true });
    expect(await screen.findByTestId(TEST_ID_CARD_TOOLS_CONNECTING)).toBeTruthy();
    await act(async () => pending.finish());
    await waitFor(() => expect(screen.queryByTestId(TEST_ID_CARD_TOOLS_CONNECTING)).toBeNull());
  });

  it("确认卡启用：同样后台预热；预热失败不弹错误", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [neverSynced],
      [CMD.MCP_GET_SERVER]: () => detail({ enabled: false }),
      [CMD.MCP_TRUST_SERVER]: () => summary(),
      [CMD.MCP_SET_ENABLED]: () => summary(),
      [CMD.MCP_LIST_TOOLS]: () => Promise.reject(new Error("spawn failed")),
    });
    render(<McpSection />);
    fireEvent.click(await screen.findByRole("switch"));
    await screen.findByTestId("mcp-trust-command");
    fireEvent.click(screen.getByRole("button", { name: "启用" }));
    await waitFor(() => expect(listToolsCalls()).toHaveLength(1));
    expect(listToolsCalls()[0][1]).toEqual({ serverId: "srv-fs", refresh: true });
    await waitFor(() => expect(screen.queryByTestId(TEST_ID_CARD_TOOLS_CONNECTING)).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
