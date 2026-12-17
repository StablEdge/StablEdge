import { describe, expect, it } from "vitest";
import type {
  CliToolEntry,
  McpServerSummary,
  McpToolView,
  PluginRecord,
} from "../../../../generated/commands";
import { needsWorkspaceOpen, pluginItems } from "./capabilityPluginSources";
import {
  applyModeBlock,
  cliItems,
  cliReason,
  mcpServerItems,
  mcpServerReason,
  mcpToolItems,
  type CapabilityItem,
} from "./capabilitySources";
import { filterCapabilityItems, parseCapabilityQuery } from "./capabilityCatalogFilter";

function server(patch: Partial<McpServerSummary>): McpServerSummary {
  return {
    id: "srv-1",
    name: "github",
    scope: "global",
    transport: "stdio",
    tier: "local",
    enabled: true,
    status: "ready",
    policyRule: null,
    toolCount: 3,
    newToolCount: 0,
    changedToolCount: 0,
    description: "GitHub tools",
    protocolHint: null,
    lastError: null,
    ...patch,
  };
}

function tool(patch: Partial<McpToolView>): McpToolView {
  return {
    name: "create_issue",
    canonicalName: "mcp__github__create_issue",
    title: null,
    description: null,
    annotations: null,
    enabled: true,
    state: "accepted",
    approvalState: "ask",
    ...patch,
  } as McpToolView;
}

function plugin(
  id: string,
  status: string,
  manifest: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): PluginRecord {
  return {
    plugin_id: id,
    status,
    manifest: { name: id, version: "1.0.0", workers: [{ id: "w" }], ...manifest },
    ...extra,
  } as unknown as PluginRecord;
}

const WS_MANIFEST = { contributions: { workspaces: [{ id: "main", title: "Main" }] } };
const WS_GRANT = {
  workspace_permissions: [{ workspace_id: "main", permission: "ui.workspace", granted: true }],
};
const NONE: ReadonlySet<string> = new Set();

describe("capability sources", () => {
  it("对话插件：有 Worker 且有 Skill 才列，active = 已点亮或常驻", () => {
    const items = pluginItems(
      [
        plugin("demo.on", "enabled", { agent_integration: { skill_entrypoint: "SKILL.md" } }),
        plugin("demo.idle", "enabled", { contributions: { skills: [{}] } }),
        plugin("demo.noskill", "enabled", {}),
        plugin("demo.noworker", "enabled", { workers: [], agent_integration: {} }),
      ],
      { locale: "zh-CN", activeIds: new Set(["demo.on"]), openedIds: NONE },
    );
    expect(items.map((i) => [i.ref.target, i.reason, i.active, i.pluginAccess])).toEqual([
      ["demo.on", null, true, "conversation"],
      ["demo.idle", null, false, "conversation"],
    ]);
  });

  it("工作区插件：拿到 ui.workspace 授权才列为工作区条目，active = 本对话已打开", () => {
    const items = pluginItems(
      [
        plugin("demo.ws", "enabled", WS_MANIFEST, WS_GRANT),
        plugin("demo.wsopen", "enabled", WS_MANIFEST, { granted_permissions: ["ui.workspace"] }),
        // 已启用但没拿到 ui.workspace 授权：Host 不会让它打开，菜单不列。
        plugin("demo.wsnogrant", "enabled", {
          ...WS_MANIFEST,
          agent_integration: { skill_entrypoint: "SKILL.md" },
        }),
      ],
      { locale: "zh-CN", activeIds: new Set(["demo.ws"]), openedIds: new Set(["demo.wsopen"]) },
    );
    expect(items.map((i) => [i.ref.target, i.reason, i.active, i.pluginAccess])).toEqual([
      ["demo.ws", null, false, "workspace"],
      ["demo.wsopen", null, true, "workspace"],
    ]);
    expect(items[0].workspace?.workspace.id).toBe("main");
    expect(items.map(needsWorkspaceOpen)).toEqual([true, false]);
  });

  it("没启用的按状态置灰：停用 / 正在启用 / 启用失败；有工作区的不要求 Skill", () => {
    const skill = { agent_integration: { skill_entrypoint: "SKILL.md" } };
    const items = pluginItems(
      [
        plugin("demo.off", "disabled", { contributions: { skills: [{}] } }),
        plugin("demo.going", "enabling", skill),
        plugin("demo.broken", "failed", skill),
        plugin("demo.leaving", "uninstalling", skill),
        plugin("demo.wsoff", "disabled", { ...WS_MANIFEST, workers: [] }, WS_GRANT),
        plugin("demo.offnoskill", "disabled", {}),
      ],
      { locale: "zh-CN", activeIds: new Set(["demo.off"]), openedIds: new Set(["demo.wsoff"]) },
    );
    expect(items.map((i) => [i.ref.target, i.reason, i.active, i.pluginAccess])).toEqual([
      ["demo.off", "plugin_disabled", false, "conversation"],
      ["demo.going", "plugin_enabling", false, "conversation"],
      ["demo.broken", "plugin_failed", false, "conversation"],
      ["demo.leaving", "plugin_disabled", false, "conversation"],
      ["demo.wsoff", "plugin_disabled", false, "workspace"],
    ]);
    expect(items.some(needsWorkspaceOpen)).toBe(false);
  });

  it("每个 plugin_id 只出一条：多工作区、重复记录都只列一次", () => {
    const multi = {
      contributions: {
        workspaces: [
          { id: "main", title: "Main" },
          { id: "side", title: "Side" },
        ],
      },
    };
    const items = pluginItems(
      [
        plugin("demo.multi", "enabled", multi, { granted_permissions: ["ui.workspace"] }),
        plugin("demo.dup", "enabled", { agent_integration: {} }),
        plugin("demo.dup", "disabled", { agent_integration: {} }),
        plugin("demo.multi", "enabled", multi, { granted_permissions: ["ui.workspace"] }),
      ],
      { locale: "zh-CN", activeIds: NONE, openedIds: NONE },
    );
    expect(items.map((i) => i.ref.target)).toEqual(["demo.multi", "demo.dup"]);
    expect(items[0].workspace?.workspace.id).toBe("main");
    expect(items[1].reason).toBeNull();
  });

  it("MCP 服务：状态优先，其次工具数；故障 / 退避只提示", () => {
    expect(mcpServerReason(server({ status: "disabled", enabled: false }))).toBe("mcp_disabled");
    expect(mcpServerReason(server({ status: "untrusted" }))).toBe("mcp_untrusted");
    expect(mcpServerReason(server({ status: "policy_blocked" }))).toBe("mcp_policy_blocked");
    expect(mcpServerReason(server({ status: "config_invalid" }))).toBe("mcp_config_invalid");
    expect(mcpServerReason(server({ toolCount: 2, newToolCount: 2 }))).toBe("mcp_no_tools");
    expect(mcpServerReason(server({}))).toBeNull();
    const [faulted] = mcpServerItems([server({ status: "faulted" })]);
    expect([faulted.reason, faulted.notice, faulted.serverId]).toEqual([
      null,
      "mcp_faulted",
      "srv-1",
    ]);
    expect(mcpServerItems([server({ status: "backoff" })])[0].notice).toBe("mcp_backoff");
  });

  it("MCP 工具：去掉已移除的，新工具待审、配置禁用、策略拦截置灰，继承服务器原因", () => {
    const tools = [
      tool({}),
      tool({ name: "gone", canonicalName: "mcp__github__gone", state: "removed" }),
      tool({ name: "fresh", canonicalName: "mcp__github__fresh", state: "new" }),
      tool({ name: "off", canonicalName: "mcp__github__off", enabled: false }),
      tool({ name: "deny", canonicalName: "mcp__github__deny", approvalState: "blocked" }),
      tool({ name: "nameless", canonicalName: "" }),
    ];
    const items = mcpToolItems({ reason: null, serverId: "srv-1" }, tools);
    expect(items.map((i) => [i.ref.target, i.reason])).toEqual([
      ["mcp__github__create_issue", null],
      ["mcp__github__fresh", "tool_pending_review"],
      ["mcp__github__off", "tool_disabled"],
      ["mcp__github__deny", "mcp_policy_blocked"],
    ]);
    const inherited = mcpToolItems({ reason: "mcp_untrusted", serverId: "srv-1" }, [tool({})]);
    expect(inherited[0].reason).toBe("mcp_untrusted");
  });

  it("CLI：status 优先，其次 enabled；按需下载可选带提示", () => {
    expect(cliReason({ status: "not_found", enabled: false })).toBe("cli_not_found");
    expect(cliReason({ status: "error", enabled: true })).toBe("cli_error");
    expect(cliReason({ status: "installed", enabled: false })).toBe("cli_disabled");
    expect(cliReason({ status: "installed" })).toBe("cli_disabled");
    const [npx] = cliItems([
      { name: "gh", status: "on_demand", enabled: true, summary: "GitHub CLI" } as CliToolEntry,
    ]);
    expect([npx.reason, npx.notice, npx.description]).toEqual([
      null,
      "cli_on_demand",
      "GitHub CLI",
    ]);
  });

  it("模式不允许时只把本身可用的 MCP / CLI 改标 mode_blocked，插件不受影响", () => {
    const items = [
      ...pluginItems([plugin("demo.on", "enabled", { agent_integration: {} })], {
        locale: "zh-CN",
        activeIds: NONE,
        openedIds: NONE,
      }),
      ...mcpServerItems([server({}), server({ id: "srv-2", name: "x", status: "untrusted" })]),
      ...cliItems([{ name: "gh", status: "installed", enabled: true } as CliToolEntry]),
    ];
    const blocked = applyModeBlock(items, false);
    expect(blocked.map((i) => i.reason)).toEqual([
      null,
      "mode_blocked",
      "mcp_untrusted",
      "mode_blocked",
    ]);
    expect(applyModeBlock(items, true)).toBe(items);
  });
});

describe("capability filter", () => {
  const entry = (
    kind: CapabilityItem["ref"]["kind"],
    target: string,
    extra: Partial<CapabilityItem> = {},
  ) =>
    ({
      ref: { kind, title: target, target },
      description: "",
      reason: null,
      notice: null,
      ...extra,
    }) as CapabilityItem;

  it("解析种类前缀", () => {
    expect(parseCapabilityQuery(" MCP:Git ")).toEqual({ text: "git", kind: "mcp_server" });
    expect(parseCapabilityQuery("tool:issue").kind).toBe("mcp_tool");
    expect(parseCapabilityQuery("foo:bar")).toEqual({ text: "foo:bar", kind: null });
  });

  it("名字 → 显示名 → 描述三级匹配，可用在前", () => {
    const items = [
      entry("cli", "zz", { description: "git helper" }),
      entry("plugin", "demo.p", { ref: { kind: "plugin", title: "Git 面板", target: "demo.p" } }),
      entry("mcp_server", "git", { reason: "mcp_untrusted" }),
      entry("cli", "git"),
      entry("cli", "other"),
    ];
    const result = filterCapabilityItems(items, parseCapabilityQuery("git"));
    expect(result.map((i) => `${i.ref.kind}:${i.ref.target}`)).toEqual([
      "cli:git",
      "plugin:demo.p",
      "cli:zz",
      "mcp_server:git",
    ]);
    expect(filterCapabilityItems(items, parseCapabilityQuery("mcp:")).length).toBe(1);
  });
});
