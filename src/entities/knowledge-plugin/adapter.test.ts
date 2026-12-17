import { describe, expect, it } from "vitest";
import { adaptPlugin, isPluginWire } from "./adapter";

describe("knowledge plugin wire adapters", () => {
  it("accepts the generated host shape", () => {
    const value = {
      plugin_id: "example.workspace",
      version: "1.0.0",
      source: "package",
      status: "enabled",
      permissions: ["ui.workspace", "storage.kv"],
      granted_permissions: ["ui.workspace"],
      manifest: { name: "Workspace", capabilities: ["ui.workspace"] },
    };
    expect(isPluginWire(value)).toBe(true);
    if (isPluginWire(value)) {
      expect(adaptPlugin(value).pluginId).toBe("example.workspace");
      expect(adaptPlugin(value).capabilities).toEqual(["ui.workspace", "storage.kv"]);
      expect(adaptPlugin(value).grantedPermissions).toEqual(["ui.workspace"]);
    }
  });

  it("accepts v3 manifests that omit empty capabilities", () => {
    const value = {
      plugin_id: "com.stabledge.obsidian-notes",
      version: "0.1.0",
      source: "package",
      status: "enabled",
      permissions: ["agent.context", "agent.events", "storage.kv", "ui.workspace"],
      manifest: {
        name: "Obsidian Notes",
        requested_permissions: [
          { permission: "storage.kv", worker: "main" },
          { permission: "agent.context", worker: "main" },
        ],
        contributions: { workspaces: [{ id: "main" }] },
      },
    };
    expect(isPluginWire(value)).toBe(true);
    if (isPluginWire(value)) {
      expect(adaptPlugin(value).capabilities).toContain("ui.workspace");
      expect(adaptPlugin(value).capabilities).toContain("storage.kv");
    }
  });

  it("collects workspaces whose window launches from the entry", () => {
    const value = {
      plugin_id: "com.example.float",
      version: "1.0.0",
      source: "package",
      status: "enabled",
      permissions: ["ui.workspace", "ui.window"],
      manifest: {
        name: "Float",
        contributions: {
          workspaces: [{ id: "float_ui" }, { id: "main" }, { id: "side" }, { id: "bare" }],
          windows: [
            { id: "clock", workspace: "float_ui", launch: "window" },
            { id: "mini", workspace: "main", launch: "panel" },
            { id: "helper", workspace: "side" },
          ],
        },
      },
    };
    expect(isPluginWire(value)).toBe(true);
    if (isPluginWire(value)) {
      // 显式 window、没写 launch 的隐式主窗口都算；panel 与没有窗口的 workspace 保留面板。
      expect(adaptPlugin(value).launchWindowWorkspaceIds).toEqual(["float_ui", "side"]);
    }
  });

  it("carries display metadata and resolves the plugin type", () => {
    const value = {
      plugin_id: "com.stabledge.obsidian-notes",
      version: "0.2.0",
      source: "package",
      status: "enabled",
      installed_at: 1_700_000_000,
      updated_at: 1_700_000_500,
      manifest: {
        name: "Obsidian Notes",
        display_name: "Obsidian Notes",
        publisher: "stabledge",
        minimum_app_version: "0.3.7",
        icon: { resource_id: "app-icon" },
        i18n: {
          default_locale: "en-US",
          languages: [
            { locale: "zh-CN", label: "简体中文", display_name: "黑曜石笔记", workspaces: {} },
            { locale: "en-US", label: "English", display_name: "Obsidian Notes", workspaces: {} },
          ],
        },
        contributions: {
          workspaces: [{ id: "main" }],
          resources: [
            { id: "app-icon", path: "payload/resources/icon.png", media_type: "image/png" },
          ],
        },
      },
    };
    expect(isPluginWire(value)).toBe(true);
    if (!isPluginWire(value)) return;
    const plugin = adaptPlugin(value);
    expect(plugin.pluginType).toBe("workspace");
    expect(plugin.hasIcon).toBe(true);
    expect(plugin.languageLabels).toEqual(["简体中文", "English"]);
    expect(plugin.publisher).toBe("stabledge");
    expect(plugin.minimumAppVersion).toBe("0.3.7");
    expect(plugin.installedAt).toBe(1_700_000_000);
  });

  it("reports no icon when the declared resource is missing", () => {
    const value = {
      plugin_id: "example.noicon",
      version: "1.0.0",
      source: "package",
      status: "enabled",
      manifest: {
        name: "No Icon",
        icon: { resource_id: "app-icon" },
        contributions: { resources: [] },
      },
    };
    expect(isPluginWire(value)).toBe(true);
    if (isPluginWire(value)) expect(adaptPlugin(value).hasIcon).toBe(false);
  });

  it("rejects malformed external payloads", () => {
    expect(isPluginWire({ plugin_id: 1 })).toBe(false);
  });

  describe("declinedWorkspacePermissions", () => {
    function declinedOf(workspacePermissions: unknown): string[] | undefined {
      const value = {
        plugin_id: "com.example.float",
        version: "1.0.0",
        source: "package",
        status: "installed",
        workspace_permissions: workspacePermissions,
        manifest: { name: "Float", contributions: { workspaces: [{ id: "main" }] } },
      };
      if (!isPluginWire(value)) throw new Error("fixture must be a plugin wire");
      return adaptPlugin(value).declinedWorkspacePermissions;
    }

    function state(workspace: string, permission: string, granted: boolean, declined?: boolean) {
      const base = { workspace_id: workspace, permission, granted };
      return declined === undefined ? base : { ...base, declined };
    }

    it("lists permissions the user declined and never granted, deduped and sorted", () => {
      expect(
        declinedOf([
          state("main", "ui.window.transparent", false, true),
          state("side", "ui.window.transparent", false, true),
          state("main", "ui.window.always_on_top", false, true),
          state("main", "ui.window.position", true, false),
        ]),
      ).toEqual(["ui.window.always_on_top", "ui.window.transparent"]);
    });

    it("treats a missing declined flag as false", () => {
      expect(declinedOf([state("main", "ui.window.transparent", false)])).toEqual([]);
    });

    it("skips a permission declined in one workspace but granted in another", () => {
      expect(
        declinedOf([
          state("main", "ui.window.transparent", false, true),
          state("side", "ui.window.transparent", true),
        ]),
      ).toEqual([]);
    });

    it("is empty for old hosts without workspace_permissions or with malformed entries", () => {
      expect(declinedOf(undefined)).toEqual([]);
      expect(declinedOf("nope")).toEqual([]);
      expect(declinedOf([{ permission: "ui.window.transparent", declined: true }])).toEqual([]);
    });
  });

  it("classifies optional workspace-scoped permissions even when worker is host", () => {
    const value = {
      plugin_id: "com.example.permissions",
      version: "1.0.0",
      source: "package",
      status: "enabled",
      manifest: {
        name: "Permissions",
        requested_permissions: [
          { permission: "ui.open_external", worker: "host", optional: true },
          { permission: "agent.trigger", worker: "host", optional: true },
          { permission: "agent.capture", worker: "host", optional: true },
          { permission: "storage.kv", worker: "main", optional: true },
          { permission: "net.fetch", worker: "host", optional: true },
        ],
        contributions: { workspaces: [{ id: "main" }] },
      },
    };
    expect(isPluginWire(value)).toBe(true);
    if (!isPluginWire(value)) return;
    const plugin = adaptPlugin(value);
    expect(plugin.optionalWorkspacePermissions).toEqual([
      "ui.open_external",
      "agent.trigger",
      "agent.capture",
      "storage.kv",
    ]);
    expect(plugin.optionalHostPermissions).toEqual(["net.fetch"]);
  });
});
