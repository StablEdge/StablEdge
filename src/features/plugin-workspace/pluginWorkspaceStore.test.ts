import { describe, expect, it } from "vitest";
import type { PluginRecord } from "../../generated/commands";
import { mapAvailablePluginWorkspaces, type PluginWorkspaceEntry } from "./pluginWorkspaceStore";
import {
  agentBindableEntries,
  collectAgentBindings,
  type AgentBindingSlice,
} from "./agentBindings";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";

describe("mapAvailablePluginWorkspaces", () => {
  it("does not let a legacy v1 plugin hide later v2 workspaces", () => {
    const records = [
      pluginRecord("legacy.knowledge", {
        schema_version: 1,
        capabilities: ["knowledge_provider"],
      }),
      pluginRecord("legacy.workspace", {
        schema_version: 2,
        capabilities: ["ui.workspace"],
        workspaces: [
          {
            id: "main",
            title: "Legacy workspace",
            entrypoint: "payload/ui/index.html",
            bridge_version: "1.0",
            allowed_placements: ["replace_editor"],
            default_placement: "replace_editor",
          },
        ],
      }),
    ];

    const available = mapAvailablePluginWorkspaces(records);

    expect(available).toHaveLength(1);
    expect(available[0]?.pluginId).toBe("legacy.workspace");
  });

  it("uses only capabilities that are both declared and granted", () => {
    const available = mapAvailablePluginWorkspaces([
      pluginRecord(
        "optional.workspace",
        {
          schema_version: 3,
          requested_permissions: [
            { permission: "ui.workspace", worker: "host", optional: false },
            { permission: "agent.events", worker: "host", optional: true },
            { permission: "files.dialog", worker: "host", optional: true },
          ],
          contributions: {
            workspaces: [
              {
                id: "main",
                title: "Main",
                entrypoint: "payload/ui/index.html",
                bridge_version: "1.0",
                allowed_placements: ["replace_editor"],
                default_placement: "replace_editor",
              },
            ],
          },
        },
        ["ui.workspace", "agent.events", "undeclared.permission"],
      ),
    ]);

    expect(available).toHaveLength(1);
    expect(available[0]?.capabilities).toEqual(["ui.workspace", "agent.events"]);
  });

  it("keeps grants isolated between workspaces", () => {
    const workspaces = [
      {
        id: "a",
        title: "A",
        entrypoint: "payload/ui/a.html",
        bridge_version: "1.0",
        allowed_placements: ["replace_editor"],
        default_placement: "replace_editor",
      },
      {
        id: "b",
        title: "B",
        entrypoint: "payload/ui/b.html",
        bridge_version: "1.0",
        allowed_placements: ["replace_editor"],
        default_placement: "replace_editor",
      },
    ];
    const available = mapAvailablePluginWorkspaces([
      pluginRecord(
        "matrix.workspace",
        {
          schema_version: 3,
          requested_permissions: [
            { permission: "ui.workspace", worker: "host", optional: false },
            { permission: "files.dialog", worker: "host", optional: true },
          ],
          contributions: { workspaces },
        },
        ["ui.workspace", "files.dialog"],
        [
          { workspace_id: "a", permission: "ui.workspace", granted: true },
          { workspace_id: "a", permission: "files.dialog", granted: true },
          { workspace_id: "b", permission: "ui.workspace", granted: true },
          { workspace_id: "b", permission: "files.dialog", granted: false },
        ],
      ),
    ]);

    expect(available.map((item) => item.workspace.id)).toEqual(["a", "b"]);
    expect(available.find((item) => item.workspace.id === "a")?.capabilities).toContain(
      "files.dialog",
    );
    expect(available.find((item) => item.workspace.id === "b")?.capabilities).not.toContain(
      "files.dialog",
    );
  });

  it("adds only effective Host grants to ready capabilities", () => {
    const available = mapAvailablePluginWorkspaces([
      pluginRecord(
        "host.workspace",
        {
          schema_version: 3,
          requested_permissions: [
            { permission: "net.fetch", worker: "host", optional: true },
            { permission: "system.metrics.read", worker: "host", optional: true },
          ],
          contributions: {
            workspaces: [
              {
                id: "main",
                title: "Main",
                entrypoint: "payload/ui/index.html",
                bridge_version: "1.0",
                allowed_placements: ["replace_editor"],
                default_placement: "replace_editor",
              },
            ],
          },
        },
        ["ui.workspace"],
        [{ workspace_id: "main", permission: "ui.workspace", granted: true }],
        [
          { permission: "net.fetch", scope_json: "null", granted: true },
          { permission: "system.metrics.read", scope_json: "null", granted: false },
        ],
      ),
    ]);

    expect(available[0]?.capabilities).toContain("net.fetch");
    expect(available[0]?.capabilities).not.toContain("system.metrics.read");
  });

  it("只有声明的图标资源确实存在时才标记 hasIcon", () => {
    const workspace = {
      id: "main",
      title: "Main",
      entrypoint: "payload/ui/index.html",
      bridge_version: "1.0",
      allowed_placements: ["replace_editor"],
      default_placement: "replace_editor",
    };
    const available = mapAvailablePluginWorkspaces([
      pluginRecord("with.icon", {
        schema_version: 3,
        icon: { resource_id: "icon" },
        contributions: { workspaces: [workspace], resources: [{ id: "icon" }] },
      }),
      pluginRecord("dangling.icon", {
        schema_version: 3,
        icon: { resource_id: "icon" },
        contributions: { workspaces: [workspace], resources: [] },
      }),
      pluginRecord("no.icon", { schema_version: 3, contributions: { workspaces: [workspace] } }),
    ]);

    expect(available.map((item) => [item.pluginId, item.hasIcon])).toEqual([
      ["with.icon", true],
      ["dangling.icon", false],
      ["no.icon", false],
    ]);
  });
});

describe("collectAgentBindings", () => {
  it("绑本对话全部可集成工作区且聚焦的排最前；解绑与未就绪的不入列", () => {
    const state: AgentBindingSlice = {
      sessions: {
        ["plugin:a:main" as WorkspaceLeafId]: entry("plugin-a", "main", 3),
        ["plugin:b:studio" as WorkspaceLeafId]: entry("plugin-b", "studio", 7),
        // 快照未就绪：不可绑定。
        ["plugin:c:main" as WorkspaceLeafId]: entry("plugin-c", "main", null),
        // 不支持 Agent 集成：不可绑定。
        ["plugin:d:main" as WorkspaceLeafId]: entry("plugin-d", "main", 1, false),
      },
      focusedLeafId: "plugin:b:studio" as WorkspaceLeafId,
      bindingDisabled: {},
      anchors: {
        "plugin:a:main": "t1",
        "plugin:b:studio": "t1",
        "plugin:c:main": "t1",
        "plugin:d:main": "t1",
      },
    };

    const bindings = collectAgentBindings(state, "t1");
    expect(bindings.map((b) => b.plugin_id)).toEqual(["plugin-b", "plugin-a"]);
    expect(bindings[0]).toMatchObject({
      instance_id: "instance-plugin-b",
      workspace_id: "studio",
      snapshot_version: 7,
      skill_name: "plugin.plugin-b",
    });

    // 芯片解绑后不再随消息签发，但仍出现在可切换列表里。
    state.bindingDisabled = { ["plugin:b:studio" as WorkspaceLeafId]: true };
    expect(collectAgentBindings(state, "t1").map((b) => b.plugin_id)).toEqual(["plugin-a"]);
    const entries = agentBindableEntries(state, "t1");
    expect(entries.map((item) => [item.entry.session.plugin_id, item.disabled])).toEqual([
      ["plugin-b", true],
      ["plugin-a", false],
    ]);
  });

  it("只签发锚定在目标对话的插件块，别的对话打开的不溢出", () => {
    const state: AgentBindingSlice = {
      sessions: {
        ["plugin:a:main" as WorkspaceLeafId]: entry("plugin-a", "main", 3),
        ["plugin:b:main" as WorkspaceLeafId]: entry("plugin-b", "main", 4),
        ["plugin:c:main" as WorkspaceLeafId]: entry("plugin-c", "main", 5),
      },
      focusedLeafId: null,
      bindingDisabled: {},
      // c 没有锚点（恢复出来但从未在任何对话里打开）：哪个对话都不签。
      anchors: { "plugin:a:main": "t1", "plugin:b:main": "t2" },
    };
    expect(collectAgentBindings(state, "t1").map((b) => b.plugin_id)).toEqual(["plugin-a"]);
    expect(collectAgentBindings(state, "t2").map((b) => b.plugin_id)).toEqual(["plugin-b"]);
    expect(collectAgentBindings(state, "t3")).toEqual([]);
  });
});

function entry(
  pluginId: string,
  workspaceId: string,
  snapshotVersion: number | null,
  agentIntegration = true,
): PluginWorkspaceEntry {
  return {
    session: {
      instance_id: `instance-${pluginId}`,
      plugin_id: pluginId,
      workspace_id: workspaceId,
    },
    definition: {
      pluginId,
      pluginVersion: "1.0.0",
      agentIntegration: agentIntegration ? { skill_entrypoint: "payload/agent/SKILL.md" } : null,
    },
    titleOverride: null,
    dirty: false,
    snapshotVersion,
  } as unknown as PluginWorkspaceEntry;
}

function pluginRecord(
  pluginId: string,
  manifest: Record<string, unknown>,
  grantedPermissions: string[] = ["ui.workspace"],
  workspacePermissions?: PluginRecord["workspace_permissions"],
  hostPermissions?: PluginRecord["host_permissions"],
): PluginRecord {
  return {
    plugin_id: pluginId,
    version: "1.0.0",
    source: "test",
    status: "enabled",
    manifest: {
      plugin_id: pluginId,
      name: pluginId,
      version: "1.0.0",
      minimum_app_version: "0.3.6",
      platforms: ["windows-x86_64"],
      files: {},
      publisher: "Test",
      signature: "test",
      ...manifest,
    },
    permissions: [],
    granted_permissions: grantedPermissions,
    ...(workspacePermissions === undefined ? {} : { workspace_permissions: workspacePermissions }),
    ...(hostPermissions === undefined ? {} : { host_permissions: hostPermissions }),
    installed_at: 0,
    updated_at: 0,
  } as unknown as PluginRecord;
}
