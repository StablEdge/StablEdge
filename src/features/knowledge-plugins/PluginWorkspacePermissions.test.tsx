/**
 * 工作区可选权限开关（12-02 起是行尾 Switch）：关掉即走 `plugin_workspace_permission_set(..., false)`
 * （Rust 侧先关该插件窗口再撤销），之后刷新插件列表。
 * `ui.window.autostart` 已由安装页「启动方式」取代（用户 11-14），这里不再列出。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import type { PluginWorkspacePermissionGrant } from "../../generated/commands";
import { PluginWorkspacePermissions } from "./PluginWorkspacePermissions";

const AUTOSTART = "ui.window.autostart";
const TRANSPARENT = "ui.window.transparent";
const PLUGIN_ID = "com.example.window";
const WORKSPACE_ID = "main";

const mocks = vi.hoisted(() => ({
  listWorkspace: vi.fn<() => Promise<PluginWorkspacePermissionGrant[]>>(),
  setWorkspace:
    vi.fn<
      (
        pluginId: string,
        workspaceId: string,
        permission: string,
        granted: boolean,
      ) => Promise<PluginWorkspacePermissionGrant[]>
    >(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("./api", () => ({
  listPluginHostPermissions: vi.fn(async () => []),
  setPluginHostPermission: vi.fn(async () => []),
  listPluginWorkspacePermissions: mocks.listWorkspace,
  setPluginWorkspacePermission: mocks.setWorkspace,
}));

function plugin(): KnowledgePlugin {
  return {
    pluginId: PLUGIN_ID,
    name: "Window demo",
    pluginType: "workspace",
    hasIcon: false,
    languageLabels: [],
    version: "1.0.0",
    status: "enabled",
    source: "local",
    capabilities: [],
    grantedPermissions: [],
    optionalWorkspacePermissions: [AUTOSTART, TRANSPARENT],
    optionalHostPermissions: [],
    hostPermissions: [],
    hasBackgroundTasks: false,
    workspaceIds: [WORKSPACE_ID],
    hasWorkspaces: true,
    hasKnowledgeProviders: false,
    hasSkills: false,
    workers: [],
  };
}

beforeEach(() => {
  mocks.listWorkspace.mockReset().mockResolvedValue([
    { permission: AUTOSTART, granted: true },
    { permission: TRANSPARENT, granted: true },
  ]);
  mocks.setWorkspace.mockReset().mockResolvedValue([
    { permission: AUTOSTART, granted: true },
    { permission: TRANSPARENT, granted: false },
  ]);
});

describe("PluginWorkspacePermissions", () => {
  it("does not list ui.window.autostart (replaced by the launch mode)", async () => {
    render(<PluginWorkspacePermissions plugin={plugin()} disabled={false} onChanged={vi.fn()} />);
    const switches = await screen.findAllByRole("switch");
    expect(switches).toHaveLength(1);
    expect(screen.queryByText("plugins.permission.ui_window_autostart")).not.toBeInTheDocument();
  });

  it("revokes an optional window permission through the workspace permission toggle", async () => {
    const onChanged = vi.fn(async () => undefined);
    render(<PluginWorkspacePermissions plugin={plugin()} disabled={false} onChanged={onChanged} />);
    const toggle = await screen.findByRole("switch");
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));

    fireEvent.click(toggle);

    await waitFor(() =>
      expect(mocks.setWorkspace).toHaveBeenCalledWith(PLUGIN_ID, WORKSPACE_ID, TRANSPARENT, false),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
  });
});
