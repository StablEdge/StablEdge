import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";

const mocks = vi.hoisted(() => ({
  listPluginWindows: vi.fn(),
  openPluginEntry: vi.fn(),
  sessions: {} as Record<string, unknown>,
}));

vi.mock("../../../../platform/pluginWindows", () => ({
  listPluginWindows: mocks.listPluginWindows,
}));
vi.mock("../../../plugin-window/pluginEntryLaunch", () => ({
  openPluginEntry: mocks.openPluginEntry,
}));
vi.mock("../../../plugin-workspace/pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: { getState: () => ({ sessions: mocks.sessions }) },
}));

import { pluginLeafId } from "../../../../stores/workspaceLayoutTree";
import { openPluginWorkspaceForMention } from "./capabilityWorkspaceOpen";

const FLOAT = {
  pluginId: "p.float",
  workspace: { id: "float_ui" },
  launchWindowId: "float_clock",
} as unknown as AvailablePluginWorkspace;
const PANEL = {
  pluginId: "p.board",
  workspace: { id: "main" },
  launchWindowId: null,
} as unknown as AvailablePluginWorkspace;
const OPEN_FLOAT = {
  window_handle: "handle-1",
  plugin_id: "p.float",
  window_id: "float_clock",
  title: "Float",
  taskbar: true,
  always_on_top: false,
};

describe("openPluginWorkspaceForMention", () => {
  beforeEach(() => {
    mocks.listPluginWindows.mockReset().mockResolvedValue([]);
    mocks.openPluginEntry.mockReset().mockResolvedValue("window");
    mocks.sessions = {};
  });

  it("主窗口已经开着时直接算成功，不再开窗", async () => {
    mocks.listPluginWindows.mockResolvedValue([OPEN_FLOAT]);
    await expect(openPluginWorkspaceForMention(FLOAT, "thread-1")).resolves.toBe(true);
    expect(mocks.openPluginEntry).not.toHaveBeenCalled();
  });

  it("主窗口没开时走入口开窗，按开窗结果判定；声明失败由菜单自己显示", async () => {
    await expect(openPluginWorkspaceForMention(FLOAT, "thread-1")).resolves.toBe(true);
    expect(mocks.openPluginEntry).toHaveBeenCalledWith({
      definition: FLOAT,
      threadKey: "thread-1",
      callerShowsFailure: true,
    });

    mocks.openPluginEntry.mockResolvedValue("window_failed");
    await expect(openPluginWorkspaceForMention(FLOAT, "thread-1")).resolves.toBe(false);
  });

  it("读不到窗口列表时按没开处理", async () => {
    mocks.listPluginWindows.mockRejectedValue(new Error("denied"));
    await expect(openPluginWorkspaceForMention(FLOAT, "thread-1")).resolves.toBe(true);
    expect(mocks.openPluginEntry).toHaveBeenCalledOnce();
  });

  it("面板插件不查窗口列表，按会话是否登记判定", async () => {
    mocks.openPluginEntry.mockResolvedValue("panel");
    await expect(openPluginWorkspaceForMention(PANEL, "thread-1")).resolves.toBe(false);
    expect(mocks.listPluginWindows).not.toHaveBeenCalled();

    mocks.sessions = { [pluginLeafId("p.board", "main")]: {} };
    await expect(openPluginWorkspaceForMention(PANEL, "thread-1")).resolves.toBe(true);
  });
});
