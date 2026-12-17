import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "../../generated/commands";
import { PluginFileInstallHost } from "./PluginFileInstallHost";
import { usePluginFileOpenStore } from "./pluginFileOpenStore";

// 每次渲染都给新的 `t`（相当于切了语言）：审阅框不能因此重拉、重建而清掉已勾的确认。
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const previewPluginPackage = vi.hoisted(() => vi.fn());
const listPlugins = vi.hoisted(() => vi.fn(() => Promise.resolve<unknown[]>([])));
const installPlugin = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/pluginWorkspace", () => ({ previewPluginPackage }));
vi.mock("../knowledge-plugins/api", () => ({
  listPlugins,
  installPlugin,
  setPluginEnabled: vi.fn(() => Promise.resolve()),
}));
vi.mock("../plugin-workspace", () => ({
  usePluginWorkspaceStore: { getState: () => ({ refresh: vi.fn(() => Promise.resolve()) }) },
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const PLUGIN_ID = "com.example.local";
const VERSION = "1.0.0";
const PACKAGE = "C:\\out\\local.seplugin";

function manifest(): PluginManifest {
  return {
    schema_version: 3,
    plugin_id: PLUGIN_ID,
    name: "Local Plugin",
    display_name: null,
    description: null,
    plugin_type: "utility",
    icon: null,
    i18n: null,
    version: VERSION,
    entrypoint: null,
    protocol_version: null,
    minimum_app_version: "0.3.8",
    capabilities: [],
    network_domains: [],
    resource_limits: null,
    workspaces: [],
    agent_integration: null,
    contributions: {
      knowledge_providers: [],
      workspaces: [],
      skills: [],
      resources: [],
      topbar_items: [],
      windows: [],
      pages: [],
      profile_items: [],
      editors: [],
      starter_cards: [],
      chat_chips: [],
    },
    workers: [],
    triggers: [],
    event_channels: [],
    credentials: [],
    requested_permissions: [],
    required_services: [],
    ai_runtime: null,
    platforms: ["windows-x86_64"],
    files: {},
    publisher: "Local user",
    publisher_key_id: null,
    signature: null,
  };
}

function installed(version: string) {
  return [{ pluginId: PLUGIN_ID, version, grantedPermissions: [], hostPermissions: [] }];
}

async function openReview() {
  render(<PluginFileInstallHost />);
  act(() => usePluginFileOpenStore.getState().enqueue([PACKAGE]));
  return screen.findByRole("button", { name: "plugins.installAndEnableBtn" });
}

beforeEach(() => {
  previewPluginPackage.mockReset().mockResolvedValue(manifest());
  listPlugins.mockReset().mockResolvedValue([]);
  installPlugin.mockClear();
});

afterEach(() => usePluginFileOpenStore.setState({ queue: [] }));

describe("PluginFileInstallHost · already installed", () => {
  it("warns before overwriting the same version and installs only after the user confirms", async () => {
    listPlugins.mockResolvedValue(installed(VERSION));
    const confirm = await openReview();

    expect(screen.getByRole("status")).toHaveTextContent("plugins.install.reinstallNotice");
    // 覆盖确认与未签名确认都要勾上，两个安装按钮才放开。
    const reinstall = screen.getByRole("checkbox", {
      name: "plugins.install.reinstallAcknowledgement",
    });
    const unsigned = screen.getByRole("checkbox", {
      name: "plugins.install.unsignedAcknowledgement",
    });
    // 签名与权限照常展示（未签名包的警告仍在，作为未签名确认项的说明）。
    expect(unsigned).toHaveAccessibleDescription(/plugins\.install\.unsignedWarning/);
    const installOnly = screen.getByRole("button", { name: "plugins.installBtn" });
    expect(confirm).toBeDisabled();
    expect(installOnly).toBeDisabled();
    fireEvent.click(unsigned);
    expect(confirm).toBeDisabled();
    fireEvent.click(reinstall);
    expect(confirm).toBeEnabled();

    fireEvent.click(installOnly);
    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([]));
    expect(installPlugin).toHaveBeenCalledTimes(1);
    expect(installPlugin).toHaveBeenCalledWith(PACKAGE, false, [], false);
  });

  it("does not overwrite the same version when the user cancels", async () => {
    listPlugins.mockResolvedValue(installed(VERSION));
    await openReview();

    fireEvent.click(screen.getByRole("button", { name: "pluginWorkers.cancel" }));
    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([]));
    expect(installPlugin).not.toHaveBeenCalled();
  });

  it("offers install as usual when a different version is installed", async () => {
    listPlugins.mockResolvedValue(installed("0.9.0"));
    const confirm = await openReview();

    expect(confirm).toHaveTextContent("plugins.installAndEnableBtn");
    expect(screen.getByRole("button", { name: "plugins.installBtn" })).toBeInTheDocument();
    expect(screen.queryByText("plugins.install.reinstallNotice")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "plugins.install.reinstallAcknowledgement" }),
    ).not.toBeInTheDocument();
  });

  it("does not pre-check appearance permissions the user declined before an upgrade", async () => {
    const requested = ["ui.window.transparent", "ui.window.position"].map((permission) => ({
      permission,
      worker: "host",
      optional: true,
      scope: null,
    }));
    previewPluginPackage.mockResolvedValue({ ...manifest(), requested_permissions: requested });
    const declinedWorkspacePermissions = [requested[0].permission];
    listPlugins.mockResolvedValue([{ ...installed("0.9.0")[0], declinedWorkspacePermissions }]);
    await openReview();

    const transparent = screen.getByRole("checkbox", { name: /\(ui\.window\.transparent\)$/ });
    expect(transparent).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /\(ui\.window\.position\)$/ })).toBeChecked();
  });
});
