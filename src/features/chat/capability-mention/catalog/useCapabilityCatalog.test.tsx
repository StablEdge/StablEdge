import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UiChatMode } from "../../../../entities/chat";

const mocks = vi.hoisted(() => ({
  listPluginRecords: vi.fn(),
  listServers: vi.fn(),
  listTools: vi.fn(),
  listCli: vi.fn(),
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../../../platform/pluginWorkspace", () => ({
  listPluginRecords: mocks.listPluginRecords,
}));
vi.mock("../../../abilities/mcp/mcpApi", () => ({
  mcpApi: { listServers: mocks.listServers, listTools: mocks.listTools },
}));
vi.mock("../../../abilities/cli/cliApi", () => ({ cliApi: { list: mocks.listCli } }));
vi.mock("../../../../platform/listen", () => ({
  listenHostEvent: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
    mocks.handlers.set(name, handler);
    return Promise.resolve(() => mocks.handlers.delete(name));
  }),
}));

import { EVENT } from "../../../../platform/events";
import { usePluginActivationStore } from "../../../plugin-workspace/pluginActivationStore";
import { useCapabilityCatalog } from "./useCapabilityCatalog";

const PLUGIN_RECORD = {
  plugin_id: "demo.ppt",
  status: "enabled",
  manifest: {
    name: "demo.ppt",
    display_name: "PPT",
    workers: [{ id: "w" }],
    agent_integration: { skill_entrypoint: "SKILL.md" },
  },
};
const SERVER = {
  id: "srv-1",
  name: "github",
  enabled: true,
  status: "ready",
  toolCount: 1,
  newToolCount: 0,
  description: null,
};
const TOOL = {
  name: "create_issue",
  canonicalName: "mcp__github__create_issue",
  title: "Create issue",
  description: null,
  enabled: true,
  state: "accepted",
  approvalState: "ask",
};
const CLI = { name: "gh", status: "installed", enabled: true };

function render(props: { chatMode?: UiChatMode; team?: boolean; open?: boolean; query?: string }) {
  return renderHook(
    (p: typeof props) =>
      useCapabilityCatalog({
        threadId: "thread-1",
        chatMode: p.chatMode ?? "agent",
        team: p.team,
        open: p.open ?? true,
        query: p.query ?? "",
      }),
    { initialProps: props },
  );
}

const keys = (items: { ref: { kind: string; target: string }; reason: string | null }[]) =>
  items.map((i) => `${i.ref.kind}:${i.ref.target}:${i.reason ?? "ok"}`);

describe("useCapabilityCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    usePluginActivationStore.setState({ catalog: [], modes: {}, activatedByThread: {} });
    mocks.listPluginRecords.mockResolvedValue([PLUGIN_RECORD]);
    mocks.listServers.mockResolvedValue([SERVER]);
    mocks.listTools.mockResolvedValue([TOOL]);
    mocks.listCli.mockResolvedValue([CLI]);
  });

  it("关着时不读宿主", () => {
    render({ open: false });
    expect(mocks.listPluginRecords).not.toHaveBeenCalled();
    expect(mocks.listServers).not.toHaveBeenCalled();
  });

  it("打开时合并三类来源，并刷新插件点亮目录", async () => {
    usePluginActivationStore.setState({ activatedByThread: { "thread-1": ["demo.ppt"] } });
    const { result } = render({});
    await waitFor(() => expect(result.current.items).toHaveLength(3));
    expect(keys(result.current.items)).toEqual([
      "plugin:demo.ppt:ok",
      "mcp_server:github:ok",
      "cli:gh:ok",
    ]);
    expect(result.current.items[0].active).toBe(true);
    expect(result.current.items[0].ref.title).toBe("PPT");
    expect(result.current.localToolsAllowed).toBe(true);
    expect(usePluginActivationStore.getState().catalog.map((p) => p.pluginId)).toEqual([
      "demo.ppt",
    ]);
  });

  it("Chat 模式与团队对话里 MCP / CLI 标为 mode_blocked，插件照常可选", async () => {
    for (const props of [
      { chatMode: "chat" as const },
      { chatMode: "agent" as const, team: true },
    ]) {
      const { result, unmount } = render(props);
      await waitFor(() => expect(result.current.items).toHaveLength(3));
      expect(result.current.localToolsAllowed).toBe(false);
      expect(keys(result.current.items)).toEqual([
        "plugin:demo.ppt:ok",
        "mcp_server:github:mode_blocked",
        "cli:gh:mode_blocked",
      ]);
      unmount();
    }
  });

  it("单个来源失败不影响其余两类", async () => {
    mocks.listServers.mockRejectedValue(new Error("host down"));
    const { result } = render({});
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.loading).toBe(false);
  });

  it("过滤词够长时懒加载工具参与匹配，目录变更后作废缓存重新加载", async () => {
    const { result, rerender } = render({ query: "i" });
    await waitFor(() => expect(result.current.items.length).toBeGreaterThan(0));
    expect(mocks.listTools).not.toHaveBeenCalled();

    rerender({ query: "issue" });
    await waitFor(() => expect(mocks.listTools).toHaveBeenCalledWith("srv-1", false));
    await waitFor(() =>
      expect(keys(result.current.items)).toEqual(["mcp_tool:mcp__github__create_issue:ok"]),
    );
    expect(result.current.toolsByServer["srv-1"]).toHaveLength(1);

    act(() => {
      mocks.handlers.get(EVENT.HOST.MCP_CATALOG_CHANGED)?.({ payload: { serverId: "srv-1" } });
    });
    await waitFor(() => expect(mocks.listTools).toHaveBeenCalledTimes(2));
  });

  it("loadTools 对同一服务器只发一次请求", async () => {
    const { result } = render({});
    await waitFor(() => expect(result.current.items).toHaveLength(3));
    await act(async () => {
      await Promise.all([result.current.loadTools("srv-1"), result.current.loadTools("srv-1")]);
    });
    await act(async () => {
      await result.current.loadTools("srv-1");
    });
    expect(mocks.listTools).toHaveBeenCalledTimes(1);
    expect(result.current.loadingTools.size).toBe(0);
  });
});
