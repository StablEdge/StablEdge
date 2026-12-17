/**
 * 双击 `.seplugin` 的安装入口：安装成功后就按审阅框里选的启动方式写入（只点「安装」也写），
 * 「安装并启用」且启用成功后再直接打开主窗口（用户 11-14：窗口插件一步打开）。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { usePluginActivationStore } from "../plugin-workspace/pluginActivationStore";
import { PluginFileInstallHost } from "./PluginFileInstallHost";
import { usePluginFileOpenStore } from "./pluginFileOpenStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const mocks = vi.hoisted(() => ({
  previewPluginPackage: vi.fn(),
  listPlugins: vi.fn(() => Promise.resolve<unknown[]>([])),
  installPlugin: vi.fn(() => Promise.resolve()),
  setPluginEnabled: vi.fn(() => Promise.resolve()),
  ensureLocalMode: vi.fn(() => Promise.resolve(true)),
  openPluginWindow: vi.fn(() => Promise.resolve({ window_handle: "h" })),
  setPluginResident: vi.fn((pluginId: string, resident: boolean) =>
    Promise.resolve(resident ? [pluginId] : []),
  ),
}));

vi.mock("../../platform/pluginWorkspace", () => ({
  previewPluginPackage: mocks.previewPluginPackage,
}));
vi.mock("../knowledge-plugins/api", () => ({
  listPlugins: mocks.listPlugins,
  installPlugin: mocks.installPlugin,
  setPluginEnabled: mocks.setPluginEnabled,
}));
vi.mock("../knowledge-plugins/useLocalModePrompt", () => ({
  useLocalModePrompt: () => ({ ensure: mocks.ensureLocalMode, dialog: null }),
}));
vi.mock("../plugin-workspace", () => ({
  usePluginWorkspaceStore: { getState: () => ({ refresh: vi.fn(() => Promise.resolve()) }) },
}));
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

const PLUGIN_ID = "com.example.float";
const PACKAGE = "C:\\out\\float.seplugin";
const OPEN_CLOCK = { plugin_id: PLUGIN_ID, window_id: "clock", user_activated: true };

/** 未签名、带一个主窗口（单实例、无 content 的隐式主窗口）的窗口插件。 */
function windowManifest(): PluginManifest {
  return {
    schema_version: 3,
    plugin_id: PLUGIN_ID,
    name: "Float",
    version: "1.0.0",
    signature: null,
    publisher: "Local user",
    minimum_app_version: "0.4.5",
    capabilities: [],
    workspaces: [],
    workers: [],
    platforms: ["windows-x86_64"],
    requested_permissions: [],
    contributions: {
      workspaces: [{ id: "float_ui", title: "Float", entrypoint: "payload/ui/index.html" }],
      windows: [{ id: "clock", workspace: "float_ui" }],
    },
  } as unknown as PluginManifest;
}

async function openReview(): Promise<void> {
  render(<PluginFileInstallHost />);
  act(() => usePluginFileOpenStore.getState().enqueue([PACKAGE]));
  await screen.findByRole("button", { name: "plugins.installAndEnableBtn" });
  const unsigned = { name: "plugins.install.unsignedAcknowledgement" };
  fireEvent.click(screen.getByRole("checkbox", unsigned));
}

function chooseResident(): void {
  fireEvent.click(screen.getByRole("radio", { name: "plugins.install.launchMode.resident" }));
}

async function confirm(name: "plugins.installBtn" | "plugins.installAndEnableBtn") {
  fireEvent.click(screen.getByRole("button", { name }));
  await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([]));
}

beforeEach(() => {
  mocks.previewPluginPackage.mockReset().mockResolvedValue(windowManifest());
  mocks.listPlugins.mockReset().mockResolvedValue([]);
  mocks.installPlugin.mockClear();
  mocks.setPluginEnabled.mockReset().mockResolvedValue(undefined);
  mocks.ensureLocalMode.mockReset().mockResolvedValue(true);
  mocks.openPluginWindow.mockClear();
  mocks.setPluginResident.mockClear();
  usePluginActivationStore.setState({ modes: {} });
});

afterEach(() => usePluginFileOpenStore.setState({ queue: [] }));

describe("PluginFileInstallHost · install launch", () => {
  it("resident + install and enable: saves resident, then opens the main window", async () => {
    await openReview();
    chooseResident();
    await confirm("plugins.installAndEnableBtn");
    await waitFor(() => expect(mocks.openPluginWindow).toHaveBeenCalledWith(OPEN_CLOCK));
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, true);
    expect(mocks.setPluginEnabled.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.openPluginWindow.mock.invocationCallOrder[0],
    );
  });

  it("manual + install and enable: writes manual, then opens the main window", async () => {
    await openReview();
    await confirm("plugins.installAndEnableBtn");
    await waitFor(() => expect(mocks.openPluginWindow).toHaveBeenCalledWith(OPEN_CLOCK));
    expect(mocks.setPluginResident).toHaveBeenCalledTimes(1);
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, false);
  });

  it("install only: saves the launch mode but does not enable or open a window", async () => {
    await openReview();
    chooseResident();
    await confirm("plugins.installBtn");
    expect(mocks.installPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setPluginEnabled).not.toHaveBeenCalled();
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, true);
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("install only, manual on first install: writes manual once", async () => {
    await openReview();
    await confirm("plugins.installBtn");
    expect(mocks.installPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.setPluginResident).toHaveBeenCalledTimes(1);
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, false);
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("still opens the window when saving the launch mode fails", async () => {
    mocks.setPluginResident.mockRejectedValueOnce(new Error("PLUGIN_NOT_ACTIVATABLE"));
    await openReview();
    chooseResident();
    await confirm("plugins.installAndEnableBtn");
    await waitFor(() => expect(mocks.openPluginWindow).toHaveBeenCalledWith(OPEN_CLOCK));
    expect(mocks.setPluginEnabled).toHaveBeenCalledWith(PLUGIN_ID, true, false);
  });

  it("does not open the window when the user declines local mode while enabling", async () => {
    mocks.listPlugins.mockResolvedValueOnce([]).mockResolvedValue([{ pluginId: PLUGIN_ID }]);
    mocks.ensureLocalMode.mockResolvedValue(false);
    await openReview();
    await confirm("plugins.installAndEnableBtn");
    expect(mocks.setPluginEnabled).not.toHaveBeenCalled();
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("opens the window after the user confirms replacing a topbar conflict", async () => {
    mocks.setPluginEnabled.mockRejectedValueOnce(
      new CommandError({
        code: ERROR_CODE.PLUGIN_TOPBAR_CONFLICT,
        message: "conflict",
        retryable: false,
        details: { conflictingPluginIds: ["com.example.other"] },
      }),
    );
    await openReview();
    chooseResident();
    fireEvent.click(screen.getByRole("button", { name: "plugins.installAndEnableBtn" }));
    const replace = await screen.findByRole("button", { name: "plugins.topbarConflict.confirm" });
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
    fireEvent.click(replace);
    await waitFor(() => expect(mocks.openPluginWindow).toHaveBeenCalledWith(OPEN_CLOCK));
    expect(mocks.setPluginEnabled).toHaveBeenLastCalledWith(PLUGIN_ID, true, true);
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, true);
  });

  it("keeps the saved launch mode when the user cancels replacing a topbar conflict", async () => {
    mocks.setPluginEnabled.mockRejectedValueOnce(
      new CommandError({
        code: ERROR_CODE.PLUGIN_TOPBAR_CONFLICT,
        message: "conflict",
        retryable: false,
        details: { conflictingPluginIds: ["com.example.other"] },
      }),
    );
    await openReview();
    chooseResident();
    fireEvent.click(screen.getByRole("button", { name: "plugins.installAndEnableBtn" }));
    const cancel = await screen.findByRole("button", { name: "plugins.uninstallDialog.cancel" });
    // 冲突对话框出现之前，启动方式已经随安装保存。
    expect(mocks.setPluginResident).toHaveBeenCalledWith(PLUGIN_ID, true);
    expect(mocks.setPluginResident.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setPluginEnabled.mock.invocationCallOrder[0],
    );
    fireEvent.click(cancel);
    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([]));
    expect(mocks.setPluginEnabled).toHaveBeenCalledTimes(1);
    expect(mocks.setPluginResident).toHaveBeenCalledTimes(1);
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
    expect(usePluginActivationStore.getState().modes).toEqual({ [PLUGIN_ID]: "resident" });
  });
});
