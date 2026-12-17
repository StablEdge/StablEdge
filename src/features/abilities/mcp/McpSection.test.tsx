import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { detail, summary } from "./__fixtures__/mcpFixtures";
import { PREF_KEY_MCP_SAFETY_SEEN, PREF_VALUE_SEEN } from "./constants";
import { McpSection } from "./McpSection";

const invoke = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());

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
  listenHostEvent: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return Promise.resolve(() => undefined);
  }),
}));

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handlers[cmd]?.(args)),
  );
}

function fire(name: string, payload: unknown) {
  act(() => listeners.get(name)?.({ payload }));
}

describe("McpSection", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    listeners.clear();
    useUiPreferences.setState({ values: { [PREF_KEY_MCP_SAFETY_SEEN]: PREF_VALUE_SEEN } });
  });

  it("按作用域分组列出服务器，显示状态与工具数", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [
        summary(),
        summary({ id: "srv-org", name: "org-db", scope: "managed", status: "policy_blocked" }),
        summary({ id: "srv-new", name: "gh", status: "untrusted", toolCount: 0 }),
      ],
    });
    render(<McpSection />);
    const rows = await screen.findAllByTestId("mcp-server-card");
    expect(rows.map((row) => row.getAttribute("data-server-id"))).toEqual([
      "srv-org",
      "srv-fs",
      "srv-new",
    ]);
    expect(screen.getByText("组织提供")).toBeTruthy();
    expect(within(rows[0]).getByText("被组织策略禁用")).toBeTruthy();
    expect(within(rows[1]).getByText("就绪")).toBeTruthy();
    expect(within(rows[1]).getByText("3 个工具")).toBeTruthy();
    // 待信任：记录是启用的，开关也按「没在用」显示。
    expect(within(rows[2]).getByRole("switch").getAttribute("aria-checked")).toBe("false");
  });

  it("没有服务器时显示空状态；首次进入显示安全提示，点我知道了后记住", async () => {
    useUiPreferences.setState({ values: {} });
    route({ [CMD.MCP_LIST_SERVERS]: () => [] });
    render(<McpSection />);
    expect(await screen.findByText("还没有添加 MCP 连接器")).toBeTruthy();
    expect(screen.getByText("使用 MCP 前请了解")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "我知道了" }));
    expect(useUiPreferences.getState().values[PREF_KEY_MCP_SAFETY_SEEN]).toBe(PREF_VALUE_SEEN);
    expect(screen.queryByText("使用 MCP 前请了解")).toBeNull();
  });

  it("状态事件就地更新该行，并重读列表", async () => {
    let calls = 0;
    route({
      [CMD.MCP_LIST_SERVERS]: () => {
        calls += 1;
        return calls === 1 ? [summary()] : [summary({ status: "faulted", toolCount: 0 })];
      },
    });
    render(<McpSection />);
    await screen.findByText("就绪");
    fire(EVENT.HOST.MCP_SERVER_STATUS, {
      serverId: "srv-fs",
      name: "fs",
      status: "faulted",
      lastError: { code: "LOCAL_MCP_SERVER_FAULTED", message: "x" },
    });
    expect(await screen.findByText("故障")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("0 个工具")).toBeTruthy());
    expect(calls).toBe(2);
  });

  it("目录与策略事件都会重读列表", async () => {
    route({ [CMD.MCP_LIST_SERVERS]: () => [summary()] });
    render(<McpSection />);
    await screen.findByText("就绪");
    const listCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === CMD.MCP_LIST_SERVERS);
    fire(EVENT.HOST.MCP_CATALOG_CHANGED, {
      serverId: "srv-fs",
      newTools: 1,
      changedTools: 0,
      removedTools: 0,
    });
    // 事件重读有去抖：等目录事件那次落地再发策略事件，两类事件各自触发一次。
    await waitFor(() => expect(listCalls().length).toBe(2));
    fire(EVENT.HOST.MCP_POLICY_CHANGED, { enabled: true });
    await waitFor(() => expect(listCalls().length).toBe(3));
  });

  it("打开未信任的服务器先弹启用确认卡，不直接启用", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary({ enabled: false, status: "disabled" })],
      [CMD.MCP_GET_SERVER]: () => detail({ enabled: false }),
    });
    render(<McpSection />);
    fireEvent.click(await screen.findByRole("switch"));
    expect(await screen.findByTestId("mcp-trust-command")).toBeTruthy();
    expect(invoke.mock.calls.some(([cmd]) => cmd === CMD.MCP_SET_ENABLED)).toBe(false);
  });

  it("已信任且指纹一致时直接启用", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary({ enabled: false, status: "disabled" })],
      [CMD.MCP_GET_SERVER]: () => detail({ enabled: false, trustedFingerprint: "fp-new" }),
      [CMD.MCP_SET_ENABLED]: () => summary(),
    });
    render(<McpSection />);
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.MCP_SET_ENABLED, {
        serverId: "srv-fs",
        enabled: true,
        scopeToken: "scope-1",
      }),
    );
    expect(screen.queryByTestId("mcp-trust-command")).toBeNull();
  });

  it("卡片显示最近错误与待审批工具数；开关不冒泡到卡片、不打开详情", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [
        summary({
          newToolCount: 2,
          changedToolCount: 1,
          lastError: { code: "UNKNOWN_CODE", message: "连不上" },
        }),
      ],
      [CMD.MCP_SET_ENABLED]: () => summary({ enabled: false }),
    });
    render(<McpSection />);
    const card = await screen.findByTestId("mcp-server-card");
    expect(within(card).getByText("连不上")).toHaveClass("text-danger");
    expect(within(card).queryByText("本地文件")).toBeNull();
    expect(within(card).getByText("3 个工具待确认")).toBeTruthy();
    fireEvent.click(within(card).getByRole("switch"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.MCP_SET_ENABLED, {
        serverId: "srv-fs",
        enabled: false,
        scopeToken: "scope-1",
      }),
    );
    expect(invoke.mock.calls.some(([cmd]) => cmd === CMD.MCP_GET_SERVER)).toBe(false);
  });

  it("更多菜单·编辑打开详情概览，查看日志打开日志标签；点菜单不冒泡到卡片", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary()],
      [CMD.MCP_GET_SERVER]: () => detail(),
      [CMD.MCP_GET_LOGS]: () => ({ stderr: [], events: [], recentCalls: [] }),
    });
    render(<McpSection />);
    fireEvent.click(await screen.findByRole("button", { name: "fs 的更多操作" }));
    expect(screen.queryByRole("radio", { name: "概览" })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
    const overview = await screen.findByRole("radio", { name: "概览" });
    expect(overview).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByRole("radio", { name: "概览" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "fs 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "查看日志" }));
    const logs = await screen.findByRole("radio", { name: "日志" });
    expect(logs).toHaveAttribute("aria-checked", "true");
    await waitFor(() =>
      expect(invoke.mock.calls.some(([cmd]) => cmd === CMD.MCP_GET_LOGS)).toBe(true),
    );
  });

  it("更多菜单·重启直接调用并重读列表；失败时显示报错", async () => {
    let fail = false;
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary()],
      [CMD.MCP_RESTART]: () => {
        if (fail) throw new Error("重启失败了");
        return summary();
      },
    });
    render(<McpSection />);
    const more = await screen.findByRole("button", { name: "fs 的更多操作" });
    fireEvent.click(more);
    fireEvent.click(await screen.findByRole("menuitem", { name: "重启" }));
    const listCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === CMD.MCP_LIST_SERVERS);
    await waitFor(() => expect(listCalls().length).toBe(2));
    expect(invoke).toHaveBeenCalledWith(CMD.MCP_RESTART, {
      serverId: "srv-fs",
      scopeToken: "scope-1",
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    fail = true;
    fireEvent.click(more);
    fireEvent.click(await screen.findByRole("menuitem", { name: "重启" }));
    expect((await screen.findByRole("alert")).textContent).toContain("重启失败了");
    expect(listCalls().length).toBe(2);
  });

  it("更多菜单·删除先二次确认：取消不删，确认后删除并重读", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary()],
      [CMD.MCP_DELETE_SERVER]: () => null,
    });
    render(<McpSection />);
    const more = await screen.findByRole("button", { name: "fs 的更多操作" });
    fireEvent.click(more);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    expect(await screen.findByText("删除 fs？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByText("删除 fs？")).toBeNull());
    expect(invoke.mock.calls.some(([cmd]) => cmd === CMD.MCP_DELETE_SERVER)).toBe(false);

    fireEvent.click(more);
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    await screen.findByText("删除 fs？");
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.MCP_DELETE_SERVER, {
        serverId: "srv-fs",
        scopeToken: "scope-1",
      }),
    );
    await waitFor(() => expect(screen.queryByText("删除 fs？")).toBeNull());
    const listCalls = invoke.mock.calls.filter(([cmd]) => cmd === CMD.MCP_LIST_SERVERS);
    expect(listCalls.length).toBe(2);
  });

  it("点卡片打开详情（默认概览）", async () => {
    route({
      [CMD.MCP_LIST_SERVERS]: () => [summary()],
      [CMD.MCP_GET_SERVER]: () => detail(),
    });
    render(<McpSection />);
    fireEvent.click(await screen.findByRole("button", { name: "fs" }));
    const overview = await screen.findByRole("radio", { name: "概览" });
    expect(overview).toHaveAttribute("aria-checked", "true");
  });
});
