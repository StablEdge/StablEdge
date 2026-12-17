import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import type { PluginManifest } from "../../generated/commands";
import {
  installAndSaveLaunchMode,
  installReviewDefaults,
  openInstallMainWindows,
  saveInstallLaunchMode,
} from "./pluginInstallLaunch";

const mocks = vi.hoisted(() => ({
  openPluginWindow: vi.fn(async () => ({ window_handle: "h" })),
  setMode: vi.fn(async () => {}),
  modes: {} as Record<string, "resident" | "on_demand">,
  warn: vi.fn(),
  installPlugin: vi.fn(async () => {}),
  markAbilityInstalled: vi.fn(),
}));

vi.mock("../../platform/pluginWindows", () => ({ openPluginWindow: mocks.openPluginWindow }));
vi.mock("./api", () => ({ installPlugin: mocks.installPlugin }));
vi.mock("../../stores/abilityHighlightStore", () => ({
  markAbilityInstalled: mocks.markAbilityInstalled,
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: mocks.warn, info: vi.fn() },
}));
vi.mock("../plugin-workspace/pluginActivationStore", () => ({
  activationMode: (state: { modes: Record<string, string> }, pluginId: string) =>
    state.modes[pluginId] ?? "on_demand",
  usePluginActivationStore: {
    getState: () => ({ modes: mocks.modes, setMode: mocks.setMode }),
  },
}));

const PLUGIN_ID = "com.example.float";

interface WindowFixture {
  id: string;
  workspace: string;
  launch?: string;
}

function manifest(workspaceIds: string[], windows: WindowFixture[]): PluginManifest {
  return {
    plugin_id: PLUGIN_ID,
    workspaces: [],
    contributions: {
      workspaces: workspaceIds.map((id) => ({ id, title: id })),
      windows,
    },
  } as unknown as PluginManifest;
}

const ONE_WINDOW = manifest(["float_ui"], [{ id: "clock", workspace: "float_ui" }]);
const TWO_WINDOWS = manifest(
  ["float_ui", "notes_ui"],
  [
    { id: "clock", workspace: "float_ui", launch: "window" },
    { id: "notes", workspace: "notes_ui", launch: "window" },
  ],
);
const PANEL_ONLY = manifest(["main"], [{ id: "mini", workspace: "main", launch: "panel" }]);

function opened(): string[] {
  return mocks.openPluginWindow.mock.calls.map(
    (call: unknown[]) => (call[0] as { window_id: string }).window_id,
  );
}

const PACKAGE = {
  path: "/tmp/float.seplugin",
  selection: [{ permission: "ui.window.position" }],
  approveTrustedWorkers: false,
};

beforeEach(() => {
  mocks.openPluginWindow.mockReset().mockResolvedValue({ window_handle: "h" });
  mocks.setMode.mockReset().mockResolvedValue(undefined);
  mocks.warn.mockReset();
  mocks.installPlugin.mockReset().mockResolvedValue(undefined);
  mocks.markAbilityInstalled.mockReset();
  mocks.modes = {};
});

describe("saveInstallLaunchMode", () => {
  it("resident: saves the mode without opening any window", async () => {
    await saveInstallLaunchMode({
      pluginId: PLUGIN_ID,
      manifest: ONE_WINDOW,
      launchMode: "resident",
    });
    expect(mocks.setMode).toHaveBeenCalledWith(PLUGIN_ID, "resident");
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("only logs when the host rejects the resident mode", async () => {
    mocks.setMode.mockRejectedValue(new Error("PLUGIN_NOT_ACTIVATABLE"));
    await expect(
      saveInstallLaunchMode({
        pluginId: PLUGIN_ID,
        manifest: ONE_WINDOW,
        launchMode: "resident",
      }),
    ).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledWith(
      "[knowledge-plugins] install launch mode save failed",
      expect.objectContaining({ pluginId: PLUGIN_ID, mode: "resident" }),
    );
  });

  it("manual on first install: writes on_demand once", async () => {
    await saveInstallLaunchMode({
      pluginId: PLUGIN_ID,
      manifest: ONE_WINDOW,
      launchMode: "on_demand",
    });
    expect(mocks.setMode).toHaveBeenCalledTimes(1);
    expect(mocks.setMode).toHaveBeenCalledWith(PLUGIN_ID, "on_demand");
  });

  it("manual on a reinstall that was resident: switches back to on_demand", async () => {
    await saveInstallLaunchMode({
      pluginId: PLUGIN_ID,
      manifest: ONE_WINDOW,
      launchMode: "on_demand",
    });
    expect(mocks.setMode).toHaveBeenCalledWith(PLUGIN_ID, "on_demand");
  });

  it("reinstall after an uninstall left it resident: manual still writes on_demand", async () => {
    // 卸载不清常驻名单：本机已没有安装记录，审阅框按首次安装预选手动，名单里却还留着它。
    mocks.modes = { [PLUGIN_ID]: "resident" };
    expect(installReviewDefaults(undefined).currentLaunchMode).toBeNull();
    await saveInstallLaunchMode({
      pluginId: PLUGIN_ID,
      manifest: ONE_WINDOW,
      launchMode: "on_demand",
    });
    expect(mocks.setMode).toHaveBeenCalledTimes(1);
    expect(mocks.setMode).toHaveBeenCalledWith(PLUGIN_ID, "on_demand");
  });

  it("does nothing when there is no launch mode to save", async () => {
    await saveInstallLaunchMode({ pluginId: PLUGIN_ID, manifest: ONE_WINDOW, launchMode: null });
    expect(mocks.setMode).not.toHaveBeenCalled();
  });

  it("does nothing for plugins without a main window", async () => {
    await saveInstallLaunchMode({
      pluginId: PLUGIN_ID,
      manifest: PANEL_ONLY,
      launchMode: "resident",
    });
    expect(mocks.setMode).not.toHaveBeenCalled();
  });
});

describe("openInstallMainWindows", () => {
  it("opens the main window as a user gesture without touching the mode", async () => {
    await openInstallMainWindows({ pluginId: PLUGIN_ID, manifest: ONE_WINDOW });
    expect(mocks.openPluginWindow).toHaveBeenCalledWith({
      plugin_id: PLUGIN_ID,
      window_id: "clock",
      user_activated: true,
    });
    expect(mocks.setMode).not.toHaveBeenCalled();
  });

  it("still opens the window after the host rejected the resident mode", async () => {
    mocks.setMode.mockRejectedValue(new Error("PLUGIN_NOT_ACTIVATABLE"));
    const launch = {
      pluginId: PLUGIN_ID,
      manifest: ONE_WINDOW,
      launchMode: "resident" as const,
    };
    await saveInstallLaunchMode(launch);
    await openInstallMainWindows(launch);
    expect(opened()).toEqual(["clock"]);
  });

  it("opens every main window in order and keeps going after a failure", async () => {
    mocks.openPluginWindow.mockRejectedValueOnce(new Error("boom"));
    await openInstallMainWindows({ pluginId: PLUGIN_ID, manifest: TWO_WINDOWS });
    expect(opened()).toEqual(["clock", "notes"]);
    expect(mocks.warn).toHaveBeenCalledWith(
      "[knowledge-plugins] install main window open failed",
      expect.objectContaining({ windowId: "clock" }),
    );
  });

  it("does nothing for plugins without a main window", async () => {
    await openInstallMainWindows({ pluginId: PLUGIN_ID, manifest: PANEL_ONLY });
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });
});

describe("installAndSaveLaunchMode", () => {
  it("install only: installs, marks the highlight, then saves resident", async () => {
    await installAndSaveLaunchMode(PACKAGE, {
      pluginId: PLUGIN_ID,
      manifest: ONE_WINDOW,
      launchMode: "resident",
    });
    expect(mocks.installPlugin).toHaveBeenCalledWith(
      PACKAGE.path,
      false,
      PACKAGE.selection,
      PACKAGE.approveTrustedWorkers,
    );
    expect(mocks.markAbilityInstalled).toHaveBeenCalledWith("plugin", PLUGIN_ID);
    expect(mocks.setMode).toHaveBeenCalledWith(PLUGIN_ID, "resident");
    expect(mocks.installPlugin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setMode.mock.invocationCallOrder[0],
    );
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("install only, manual on first install: writes on_demand once", async () => {
    await installAndSaveLaunchMode(PACKAGE, {
      pluginId: PLUGIN_ID,
      manifest: ONE_WINDOW,
      launchMode: "on_demand",
    });
    expect(mocks.installPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setMode).toHaveBeenCalledTimes(1);
    expect(mocks.setMode).toHaveBeenCalledWith(PLUGIN_ID, "on_demand");
  });

  it("does not save the mode when the install fails", async () => {
    mocks.installPlugin.mockRejectedValue(new Error("install failed"));
    await expect(
      installAndSaveLaunchMode(PACKAGE, {
        pluginId: PLUGIN_ID,
        manifest: ONE_WINDOW,
        launchMode: "resident",
      }),
    ).rejects.toThrow("install failed");
    expect(mocks.markAbilityInstalled).not.toHaveBeenCalled();
    expect(mocks.setMode).not.toHaveBeenCalled();
  });

  it("does not throw when saving the mode fails", async () => {
    mocks.setMode.mockRejectedValue(new Error("PLUGIN_NOT_ACTIVATABLE"));
    await expect(
      installAndSaveLaunchMode(PACKAGE, {
        pluginId: PLUGIN_ID,
        manifest: ONE_WINDOW,
        launchMode: "resident",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("installReviewDefaults", () => {
  it("first install: no granted permissions and no current launch mode", () => {
    expect(installReviewDefaults(undefined)).toEqual({
      initialSelectedOptionalPermissions: [],
      currentLaunchMode: null,
    });
  });

  it("reinstall: keeps granted permissions, host grants and the current launch mode", () => {
    mocks.modes = { [PLUGIN_ID]: "resident" };
    const installed = {
      pluginId: PLUGIN_ID,
      grantedPermissions: ["ui.window.position"],
      hostPermissions: [
        { permission: "net.fetch", granted: true },
        { permission: "files.dialog", granted: false },
      ],
    } as unknown as KnowledgePlugin;
    expect(installReviewDefaults(installed)).toEqual({
      initialSelectedOptionalPermissions: [
        { permission: "ui.window.position" },
        { permission: "net.fetch", worker: "host" },
      ],
      currentLaunchMode: "resident",
    });
  });

  it("reinstall: passes the permissions the user declined to the review", () => {
    const installed = {
      pluginId: PLUGIN_ID,
      grantedPermissions: [],
      declinedWorkspacePermissions: ["ui.window.transparent"],
      hostPermissions: [],
    } as unknown as KnowledgePlugin;
    expect(installReviewDefaults(installed).declinedOptionalPermissions).toEqual([
      "ui.window.transparent",
    ]);
  });
});
