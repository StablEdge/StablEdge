import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import {
  installPlugin,
  listPluginSchedules,
  listPluginWorkspacePermissions,
  retryPluginSchedule,
  setPluginScheduleEnabled,
  setPluginSchedulePaused,
  setPluginWorkspacePermission,
} from "./api";

const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve([])));

vi.mock("../../platform/invoke", () => ({ invokeCmd }));

beforeEach(() => invokeCmd.mockClear());

describe("knowledge plugin permission API", () => {
  it("passes structured optional grants to plugin install", async () => {
    const selection = [{ permission: "files.dialog" }];

    await installPlugin("D:/clean-install.seplugin");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_INSTALL, {
      packagePath: "D:/clean-install.seplugin",
      developerMode: false,
      grantedOptionalPermissions: [],
      approveTrustedWorkers: false,
      scopeToken: expect.anything(),
    });

    await installPlugin("D:/demo.seplugin", false, selection, true);
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.PLUGIN_INSTALL, {
      packagePath: "D:/demo.seplugin",
      developerMode: false,
      grantedOptionalPermissions: selection,
      approveTrustedWorkers: true,
      scopeToken: expect.anything(),
    });
  });

  it("lists and changes grants within a workspace", async () => {
    await listPluginWorkspacePermissions("com.example.demo", "main");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKSPACE_PERMISSION_LIST, {
      pluginId: "com.example.demo",
      workspaceId: "main",
    });

    await setPluginWorkspacePermission("com.example.demo", "main", "storage.kv", false);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKSPACE_PERMISSION_SET, {
      pluginId: "com.example.demo",
      workspaceId: "main",
      permission: "storage.kv",
      granted: false,
      scopeToken: expect.anything(),
    });
  });

  it("routes recovered workspace-scoped permissions through the workspace command", async () => {
    for (const permission of ["ui.open_external", "agent.trigger", "agent.capture"] as const) {
      invokeCmd.mockClear();
      await setPluginWorkspacePermission("com.example.demo", "main", permission, true);
      expect(invokeCmd).toHaveBeenCalledTimes(1);
      expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WORKSPACE_PERMISSION_SET, {
        pluginId: "com.example.demo",
        workspaceId: "main",
        permission,
        granted: true,
        scopeToken: expect.anything(),
      });
      expect(invokeCmd).not.toHaveBeenCalledWith(CMD.PLUGIN_HOST_PERMISSION_SET, expect.anything());
    }
  });

  it("routes background task controls through typed schedule commands", async () => {
    await listPluginSchedules("com.example.demo");
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.PLUGIN_SCHEDULE_LIST, {
      pluginId: "com.example.demo",
    });

    await setPluginScheduleEnabled("com.example.demo", "sync-docs", true);
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.PLUGIN_SCHEDULE_SET_ENABLED, {
      pluginId: "com.example.demo",
      triggerId: "sync-docs",
      enabled: true,
      scopeToken: expect.anything(),
    });

    await setPluginSchedulePaused("com.example.demo", "sync-docs", true);
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.PLUGIN_SCHEDULE_SET_PAUSED, {
      pluginId: "com.example.demo",
      triggerId: "sync-docs",
      paused: true,
      scopeToken: expect.anything(),
    });

    await retryPluginSchedule("com.example.demo", "sync-docs");
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.PLUGIN_SCHEDULE_RETRY, {
      pluginId: "com.example.demo",
      triggerId: "sync-docs",
    });
  });
});
