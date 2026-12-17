/**
 * 能力页插件区的安装入口：安装成功后就按审阅框里选的启动方式写入（只点「安装」也写），
 * 「安装并启用」且启用成功后再直接打开主窗口（用户 11-14：窗口插件一步打开）。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "../../generated/commands";
import { usePluginActivationStore } from "../plugin-workspace/pluginActivationStore";
import type { PluginInstallLaunchMode } from "./pluginInstallLaunchModel";
import { PluginManagerSection } from "./PluginManagerSection";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const mocks = vi.hoisted(() => ({
  listPlugins: vi.fn(() => Promise.resolve<unknown[]>([])),
  installPlugin: vi.fn(() => Promise.resolve()),
  setPluginEnabled: vi.fn(() => Promise.resolve()),
  previewCurrentLaunchMode: vi.fn(),
  previewDeclined: vi.fn(),
  openPluginWindow: vi.fn(() => Promise.resolve({ window_handle: "h" })),
  setPluginResident: vi.fn((pluginId: string, resident: boolean) =>
    Promise.resolve(resident ? [pluginId] : []),
  ),
}));

vi.mock("./api", () => ({
  listPlugins: mocks.listPlugins,
  uninstallPlugin: vi.fn(),
  installPlugin: mocks.installPlugin,
  setPluginEnabled: mocks.setPluginEnabled,
}));
vi.mock("./useLocalModePrompt", () => ({
  useLocalModePrompt: () => ({ ensure: () => Promise.resolve(true), dialog: null }),
}));
vi.mock("../plugin-workers", () => ({ PluginWorkerManager: () => null }));
vi.mock("../plugin-workspace", () => ({
  usePluginWorkspaceStore: { getState: () => ({ refresh: vi.fn(() => Promise.resolve()) }) },
}));
vi.mock("../../platform/dialog", () => ({ pickFilePath: vi.fn(() => Promise.resolve(null)) }));
vi.mock("../../platform/pluginWorkspace", () => ({ previewPluginPackage: vi.fn() }));
vi.mock("../../platform/pluginWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/pluginWindows")>()),
  openPluginWindow: mocks.openPluginWindow,
}));
vi.mock("../../platform/pluginWorkers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/pluginWorkers")>()),
  setPluginResident: mocks.setPluginResident,
  listResidentPlugins: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("./PluginStorageSummary", () => ({ PluginStorageSummary: () => null }));
vi.mock("./PluginIcon", () => ({ PluginIcon: () => null }));
vi.mock("./PluginInstallPreview", () => ({
  PluginInstallPreview: ({
    currentLaunchMode,
    declinedOptionalPermissions,
    onConfirm,
  }: {
    currentLaunchMode: PluginInstallLaunchMode | null;
    declinedOptionalPermissions?: readonly string[];
    onConfirm: (
      selection: [],
      enableAfterInstall: boolean,
      approveTrusted: boolean,
      launchMode: PluginInstallLaunchMode | null,
    ) => void;
  }) => {
    mocks.previewCurrentLaunchMode(currentLaunchMode);
    mocks.previewDeclined(declinedOptionalPermissions);
    return (
      <>
        <button type="button" onClick={() => onConfirm([], false, false, "resident")}>
          install-only-resident
        </button>
        <button type="button" onClick={() => onConfirm([], false, false, "on_demand")}>
          install-only-manual
        </button>
        <button type="button" onClick={() => onConfirm([], true, false, "resident")}>
          install-enable-resident
        </button>
        <button type="button" onClick={() => onConfirm([], true, false, "on_demand")}>
          install-enable-manual
        </button>
      </>
    );
  },
}));

const PLUGIN_ID = "com.example.float";
const PACKAGE = "/tmp/float.seplugin";
const OPEN_CLOCK = { plugin_id: PLUGIN_ID, window_id: "clock", user_activated: true };

const manifest = {
  plugin_id: PLUGIN_ID,
  name: "Float",
  contributions: {
    workspaces: [{ id: "float_ui", title: "Float" }],
    windows: [{ id: "clock", workspace: "float_ui", launch: "window" }],
  },
} as unknown as PluginManifest;

function renderSection(): void {
  render(<PluginManagerSection mode="catalog" pendingPackage={{ path: PACKAGE, manifest }} />);
}

beforeEach(() => {
  mocks.listPlugins.mockReset().mockResolvedValue([]);
  mocks.installPlugin.mockClear();
  mocks.setPluginEnabled.mockReset().mockResolvedValue(undefined);
  mocks.previewCurrentLaunchMode.mockClear();
  mocks.previewDeclined.mockClear();
  mocks.openPluginWindow.mockClear();
  mocks.setPluginResident.mockClear();
  usePluginActivationStore.setState({ modes: {} });
});

describe("PluginManagerSection · install launch", () => {
  it("first install passes no current launch mode to the review", async () => {
    renderSection();
    await screen.findByText("install-enable-resident");
    expect(mocks.previewCurrentLaunchMode).toHaveBeenLastCalledWith(null);
  });

  it("resident + install and enable: save resident, enable, then open", async () => {
    renderSection();
    fireEvent.click(await screen.findByText("install-enable-resident"));
    await waitFor(() => expect(mocks.openPluginWindow).toHaveBeenCalledWith(OPEN_CLOCK));
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, true);
    expect(mocks.setPluginResident.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setPluginEnabled.mock.invocationCallOrder[0],
    );
    expect(mocks.setPluginEnabled.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.openPluginWindow.mock.invocationCallOrder[0],
    );
  });

  it("still opens the window when saving the launch mode fails", async () => {
    mocks.setPluginResident.mockRejectedValueOnce(new Error("PLUGIN_NOT_ACTIVATABLE"));
    renderSection();
    fireEvent.click(await screen.findByText("install-enable-resident"));
    await waitFor(() => expect(mocks.openPluginWindow).toHaveBeenCalledWith(OPEN_CLOCK));
    expect(mocks.setPluginEnabled).toHaveBeenCalledWith(PLUGIN_ID, true);
  });

  it("manual + install and enable on first install: writes manual, then opens", async () => {
    renderSection();
    fireEvent.click(await screen.findByText("install-enable-manual"));
    await waitFor(() => expect(mocks.openPluginWindow).toHaveBeenCalledWith(OPEN_CLOCK));
    expect(mocks.setPluginResident).toHaveBeenCalledTimes(1);
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, false);
  });

  it("install only: saves the launch mode but does not enable or open a window", async () => {
    renderSection();
    fireEvent.click(await screen.findByText("install-only-resident"));
    await waitFor(() => expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, true));
    expect(mocks.installPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setPluginEnabled).not.toHaveBeenCalled();
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("install only, manual on first install: writes manual once", async () => {
    renderSection();
    fireEvent.click(await screen.findByText("install-only-manual"));
    await waitFor(() => expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, false));
    expect(mocks.installPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setPluginResident).toHaveBeenCalledTimes(1);
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("does not open the window when enabling fails, but keeps the saved mode", async () => {
    mocks.setPluginEnabled.mockRejectedValue(new Error("enable failed"));
    renderSection();
    fireEvent.click(await screen.findByText("install-enable-resident"));
    await waitFor(() => expect(mocks.setPluginEnabled).toHaveBeenCalled());
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, true);
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("reinstall passes the permissions the user declined to the review", async () => {
    const record = { pluginId: PLUGIN_ID, grantedPermissions: [], hostPermissions: [] };
    const declinedWorkspacePermissions = ["ui.window.transparent"];
    mocks.listPlugins.mockResolvedValue([{ ...record, declinedWorkspacePermissions }]);
    renderSection();
    await screen.findByText("install-enable-resident");
    expect(mocks.previewDeclined).toHaveBeenLastCalledWith(["ui.window.transparent"]);
  });

  it("reinstall that was resident: manual switches back to on_demand", async () => {
    usePluginActivationStore.setState({ modes: { [PLUGIN_ID]: "resident" } });
    mocks.listPlugins.mockResolvedValue([
      { pluginId: PLUGIN_ID, grantedPermissions: [], hostPermissions: [] },
    ]);
    renderSection();
    fireEvent.click(await screen.findByText("install-enable-manual"));
    expect(mocks.previewCurrentLaunchMode).toHaveBeenCalledWith("resident");
    await waitFor(() => expect(mocks.openPluginWindow).toHaveBeenCalledWith(OPEN_CLOCK));
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, false);
  });
});
