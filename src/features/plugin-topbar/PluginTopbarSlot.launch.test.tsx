import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listPluginRecords = vi.hoisted(() => vi.fn());
const openPluginWindow = vi.hoisted(() => vi.fn(async () => ({ window_handle: "h" })));
const workspaceState = vi.hoisted(() => ({
  available: [] as unknown[],
  refresh: vi.fn(async () => {}),
  open: vi.fn(async () => "leaf"),
}));

vi.mock("../../platform/pluginWorkspace", () => ({ listPluginRecords }));
vi.mock("../../platform/pluginWindows", () => ({ openPluginWindow }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(), isTauriRuntime: () => false }));
vi.mock("../../platform/listen", () => ({
  listenPluginLifecycleEvent: () => Promise.resolve(() => {}),
}));
vi.mock("../knowledge-plugins/PluginIcon", () => ({ PluginIcon: () => null }));
vi.mock("../plugin-workspace/agentBindings", () => ({ sendThreadKey: () => "thread-key" }));
vi.mock("../plugin-workspace/pluginWorkspaceStore", () => ({
  mapAvailablePluginWorkspaces: () => [],
  usePluginWorkspaceStore: { getState: () => workspaceState },
}));

import { PluginTopbarSlot } from "./PluginTopbarSlot";

function record(pluginId: string) {
  return {
    plugin_id: pluginId,
    version: "1.0.0",
    status: "enabled",
    manifest: {
      name: pluginId,
      contributions: {
        topbar_items: [
          {
            id: "item",
            side: "right",
            label: `${pluginId}-label`,
            priority: 0,
            workspace: "main",
            min_width: 0,
            max_width: 200,
            refresh_seconds: 60,
          },
        ],
      },
    },
  };
}

describe("PluginTopbarSlot · launch=window", () => {
  beforeEach(() => {
    openPluginWindow.mockClear();
    workspaceState.open.mockClear();
    workspaceState.available = [
      { pluginId: "p.float", workspace: { id: "main" }, launchWindowId: "float_clock" },
      { pluginId: "p.panel", workspace: { id: "main" }, launchWindowId: null },
    ];
    listPluginRecords.mockResolvedValue([record("p.float"), record("p.panel")]);
  });

  it("launch=window 的顶栏项开窗、不切回对话页；普通项照旧开面板", async () => {
    const onActivateChat = vi.fn();
    render(<PluginTopbarSlot side="right" maxVisible={5} onActivateChat={onActivateChat} />);

    fireEvent.click(await screen.findByText("p.float-label"));
    await waitFor(() =>
      expect(openPluginWindow).toHaveBeenCalledWith({
        plugin_id: "p.float",
        window_id: "float_clock",
        user_activated: true,
      }),
    );
    expect(onActivateChat).not.toHaveBeenCalled();
    expect(workspaceState.open).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("p.panel-label"));
    await waitFor(() => expect(workspaceState.open).toHaveBeenCalled());
    expect(onActivateChat).toHaveBeenCalledTimes(1);
  });
});
