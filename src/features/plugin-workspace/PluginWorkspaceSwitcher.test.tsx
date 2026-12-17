import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { pluginLeafId } from "../../stores/workspaceLayoutTree";

const openWindows = vi.hoisted(() => ({ current: [] as unknown[] }));
const openPluginWindow = vi.hoisted(() => vi.fn(async () => ({ window_handle: "h" })));
const focusPluginWindow = vi.hoisted(() => vi.fn(async () => {}));
const closePluginWindow = vi.hoisted(() => vi.fn(async () => {}));
const workspaceState = vi.hoisted(() => ({
  available: [] as unknown[],
  sessions: {} as Record<string, unknown>,
  focusedLeafId: null as string | null,
  refresh: vi.fn(async () => {}),
  open: vi.fn(async () => null),
  close: vi.fn(async () => {}),
  focus: vi.fn(),
}));

vi.mock("./pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: Object.assign(
    (selector: (state: typeof workspaceState) => unknown) => selector(workspaceState),
    { getState: () => workspaceState },
  ),
}));
vi.mock("./pluginWorkspaceLabels", () => ({
  workspaceTitle: (definition: { title: string }) => definition.title,
  pluginLabel: (definition: { title: string }) => definition.title,
}));
vi.mock("./usePluginActivation", () => ({
  useActivationThreadKey: () => "thread-1",
  usePluginActivationItems: () => [],
}));
vi.mock("./PluginActivationSection", () => ({ PluginActivationSection: () => null }));
vi.mock("../knowledge-plugins/PluginIcon", () => ({ PluginIcon: () => null }));
vi.mock("../plugin-window/useOpenPluginWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plugin-window/useOpenPluginWindows")>()),
  useOpenPluginWindows: () => openWindows.current,
}));
vi.mock("../../platform/pluginWindows", () => ({
  openPluginWindow,
  focusPluginWindow,
  closePluginWindow,
}));

import { PluginWorkspaceSwitcher } from "./PluginWorkspaceSwitcher";

const PANEL = { pluginId: "p.board", workspace: { id: "main" }, title: "Board" };
const IDLE = { pluginId: "p.idle", workspace: { id: "main" }, title: "Idle" };
const FLOAT = {
  pluginId: "p.float",
  workspace: { id: "float_ui" },
  title: "Float",
  launchWindowId: "float_clock",
};
const PANEL_LEAF = pluginLeafId("p.board", "main");
const IDLE_LEAF = pluginLeafId("p.idle", "main");
const FLOAT_LEAF = pluginLeafId("p.float", "float_ui");

function openMenu(onActivateChat = vi.fn()) {
  render(<PluginWorkspaceSwitcher onActivateChat={onActivateChat} />);
  fireEvent.click(screen.getByTitle("pluginWorkspace.switcher"));
  return onActivateChat;
}

function availableRow(leafId: string) {
  return document.querySelector(`[data-plugin-available="${leafId}"]`);
}

describe("PluginWorkspaceSwitcher", () => {
  beforeEach(() => {
    openWindows.current = [];
    workspaceState.sessions = {};
    workspaceState.open.mockClear();
    openPluginWindow.mockClear();
    focusPluginWindow.mockClear();
    closePluginWindow.mockClear();
  });

  it("已在「已打开」的面板不再出现在「可用插件」（对所有插件生效）", () => {
    workspaceState.available = [PANEL, IDLE];
    workspaceState.sessions = {
      [PANEL_LEAF]: { definition: PANEL, titleOverride: null, session: {} },
    };
    openMenu();

    expect(screen.getByText("pluginWorkspace.open")).toBeInTheDocument();
    expect(availableRow(PANEL_LEAF)).toBeNull();
    expect(availableRow(IDLE_LEAF)).not.toBeNull();
    expect(document.querySelectorAll("[data-plugin-available]")).toHaveLength(1);
    expect(screen.getByLabelText("pluginWorkspace.close")).toBeInTheDocument();
  });

  it("launch=window 已开时「已打开」显示窗口行（聚焦 / 关窗），不出面板行、不在可用里重复", () => {
    workspaceState.available = [FLOAT, IDLE];
    openWindows.current = [
      { plugin_id: "p.float", window_id: "float_clock", window_handle: "wh-1" },
    ];
    openMenu();

    const row = document.querySelector(`[data-plugin-open-window="${FLOAT_LEAF}"]`);
    expect(row).not.toBeNull();
    expect(availableRow(FLOAT_LEAF)).toBeNull();
    expect(screen.queryByLabelText("pluginWorkspace.close")).toBeNull();

    fireEvent.click((row as Element).querySelector("button") as Element);
    expect(focusPluginWindow).toHaveBeenCalledWith({ window_handle: "wh-1" });
    fireEvent.click(screen.getByLabelText("pluginWindow.close"));
    expect(closePluginWindow).toHaveBeenCalledWith({ window_handle: "wh-1" });
  });

  it("launch=window 未开时在可用里，点击开窗且不切回对话页、不开面板", () => {
    workspaceState.available = [FLOAT];
    const onActivateChat = openMenu();

    fireEvent.click(availableRow(FLOAT_LEAF) as Element);
    expect(openPluginWindow).toHaveBeenCalledWith({
      plugin_id: "p.float",
      window_id: "float_clock",
      user_activated: true,
    });
    expect(onActivateChat).not.toHaveBeenCalled();
    expect(workspaceState.open).not.toHaveBeenCalled();
  });

  it("普通插件点可用行：先切回对话页再开面板", async () => {
    workspaceState.available = [IDLE];
    const onActivateChat = openMenu();

    fireEvent.click(availableRow(IDLE_LEAF) as Element);
    expect(onActivateChat).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(workspaceState.open).toHaveBeenCalledWith(IDLE, undefined, "thread-1"),
    );
    expect(openPluginWindow).not.toHaveBeenCalled();
  });
});
