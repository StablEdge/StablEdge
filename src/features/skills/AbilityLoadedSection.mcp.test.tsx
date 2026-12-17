import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServerSummary } from "../../generated/commands";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { detail, summary } from "../abilities/mcp/__fixtures__/mcpFixtures";
import { useMcpFocusRequestStore } from "../abilities/mcp/mcpFocusRequestStore";
import { AbilityLoadedSection } from "./AbilityLoadedSection";

const invoke = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return Promise.resolve(() => undefined);
  }),
}));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
  captureAccountScopeToken: () => null,
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("../abilities/cli/CliLoadedSection", () => ({ CliLoadedSection: () => null }));
// 本文件测开放插件的系统：宿主平台固定成非 Linux，在哪种系统上跑结果都一样（Linux 见 `.host.test`）。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));
vi.mock("../abilities/power-pack/PowerPackLoadedSection", () => ({
  PowerPackLoadedSection: () => null,
}));

let list: McpServerSummary[] = [];

type Handlers = Record<string, (args: Record<string, unknown>) => unknown>;

function renderAll(filter: "all" | "skills" = "all", handlers: Handlers = {}) {
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(cmd === CMD.MCP_LIST_SERVERS ? list : handlers[cmd]?.(args)),
  );
  render(
    <AbilityLoadedSection
      filter={filter}
      loading={false}
      hasSkills
      skillsGrid={<div>skills-grid</div>}
      pluginSection={<div>plugin-section</div>}
      mcpSection={<div>mcp-section</div>}
    />,
  );
}

function fire(name: string, payload: unknown) {
  act(() => listeners.get(name)?.({ payload }));
}

const listedIds = () =>
  screen.queryAllByTestId("mcp-server-card").map((card) => card.getAttribute("data-server-id"));

describe("AbilityLoadedSection › 全部 · MCP 区块", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    listeners.clear();
    useMcpFocusRequestStore.getState().clearRequest();
    list = [];
  });

  it("有服务器时出现区块，排在技能之后、插件之前，完整卡片：工具数 + 开关 + ⋯", async () => {
    list = [summary()];
    renderAll();
    const section = await screen.findByTestId("mcp-loaded-section");
    expect(within(section).getByText("MCP")).toBeTruthy();
    expect(within(section).getByText("3 个工具")).toBeTruthy();
    expect(within(section).getByRole("switch", { name: "启用或停用 fs" })).toBeTruthy();
    expect(within(section).getByRole("button", { name: "fs 的更多操作" })).toBeTruthy();
    const skills = screen.getByText("skills-grid");
    const plugins = screen.getByText("plugin-section");
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(skills.compareDocumentPosition(section) & follows).toBeTruthy();
    expect(section.compareDocumentPosition(plugins) & follows).toBeTruthy();
  });

  it("一台服务器都没配时整块不渲染，也不给空态", async () => {
    list = [];
    renderAll();
    await waitFor(() => expect(invoke.mock.calls[0]?.[0]).toBe(CMD.MCP_LIST_SERVERS));
    await act(async () => undefined);
    expect(screen.queryByTestId("mcp-loaded-section")).toBeNull();
    expect(screen.getByText("plugin-section")).toBeTruthy();
  });

  it("方案 B：未信任 / 配置错误 / 策略禁用 / 未启用 / 只有新工具的也列出，各自带状态角标", async () => {
    list = [
      summary({ id: "s-untrusted", name: "a", status: "untrusted" }),
      summary({ id: "s-invalid", name: "b", status: "config_invalid" }),
      summary({ id: "s-policy", name: "c", status: "policy_blocked" }),
      summary({ id: "s-off", name: "d", status: "disabled", enabled: false }),
      summary({ id: "s-new", name: "e", toolCount: 2, newToolCount: 2 }),
      summary({ id: "s-backoff", name: "f", status: "backoff" }),
      summary({ id: "s-faulted", name: "g", status: "faulted" }),
    ];
    renderAll();
    await screen.findByTestId("mcp-loaded-section");
    expect(listedIds()).toEqual([
      "s-untrusted",
      "s-invalid",
      "s-policy",
      "s-off",
      "s-new",
      "s-backoff",
      "s-faulted",
    ]);
    const badge = (id: string) =>
      screen
        .getAllByTestId("mcp-server-card")
        .find((card) => card.getAttribute("data-server-id") === id)
        ?.querySelector("[data-status-tone]")?.textContent;
    expect(badge("s-untrusted")).toBe("待信任");
    expect(badge("s-invalid")).toBe("配置错误");
    expect(badge("s-policy")).toBe("被组织策略禁用");
    expect(badge("s-off")).toBe("已停用");
    expect(badge("s-faulted")).toBe("故障");
  });

  it("目录变化与状态事件后跟着更新：新增的列出来，变成待信任的留在原处、角标跟着变", async () => {
    list = [summary({ toolCount: 1, newToolCount: 1 })];
    renderAll();
    await waitFor(() => expect(listedIds()).toEqual(["srv-fs"]));

    list = [summary({ toolCount: 1 }), summary({ id: "srv-gh", name: "gh" })];
    fire(EVENT.HOST.MCP_CATALOG_CHANGED, {
      serverId: "srv-gh",
      newTools: 0,
      changedTools: 0,
      removedTools: 0,
    });
    await waitFor(() => expect(listedIds()).toEqual(["srv-fs", "srv-gh"]));

    list = [summary({ toolCount: 1, status: "untrusted" }), summary({ id: "srv-gh", name: "gh" })];
    fire(EVENT.HOST.MCP_SERVER_STATUS, {
      serverId: "srv-fs",
      name: "fs",
      status: "untrusted",
      lastError: null,
    });
    await waitFor(() => expect(screen.getByText("待信任")).toBeTruthy());
    expect(listedIds()).toEqual(["srv-fs", "srv-gh"]);
    expect(screen.getByRole("switch", { name: "启用或停用 fs" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("点卡片原地打开详情，不再发 MCP 聚焦请求跳页", async () => {
    list = [summary({ name: "gh", id: "srv-gh" })];
    renderAll("all", {
      [CMD.MCP_GET_SERVER]: () => detail({ summary: { name: "gh", id: "srv-gh" } }),
    });
    const section = await screen.findByTestId("mcp-loaded-section");
    fireEvent.click(within(section).getByRole("button", { name: "gh" }));
    expect(await screen.findByRole("radio", { name: "概览" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(invoke).toHaveBeenCalledWith(CMD.MCP_GET_SERVER, { serverId: "srv-gh" });
    expect(useMcpFocusRequestStore.getState().request).toBeNull();
  });

  it("在「全部」里关掉开关：带作用域令牌停用；重读后卡片还在，开关变成关、角标为已停用", async () => {
    list = [summary()];
    renderAll("all", {
      [CMD.MCP_SET_ENABLED]: () => {
        list = [summary({ enabled: false, status: "disabled" })];
        return list[0];
      },
    });
    const section = await screen.findByTestId("mcp-loaded-section");
    fireEvent.click(within(section).getByRole("switch"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.MCP_SET_ENABLED, {
        serverId: "srv-fs",
        enabled: false,
        scopeToken: "scope-1",
      }),
    );
    await waitFor(() =>
      expect(within(section).getByRole("switch")).toHaveAttribute("aria-checked", "false"),
    );
    expect(listedIds()).toEqual(["srv-fs"]);
    expect(within(section).getByText("已停用")).toBeTruthy();
  });

  it("只在「全部」里出现，技能筛选下不挂载", async () => {
    list = [summary()];
    renderAll("skills");
    await act(async () => undefined);
    expect(screen.queryByTestId("mcp-loaded-section")).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});
