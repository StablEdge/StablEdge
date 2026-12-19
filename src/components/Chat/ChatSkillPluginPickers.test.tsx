import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const fetchSkillList = vi.hoisted(() => vi.fn());
const toggleForThread = vi.hoisted(() => vi.fn());
const activationItems = vi.hoisted(() => ({ current: [] as unknown[] }));
const surfaceAnchors = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const modes = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const openWindows = vi.hoisted(() => ({ current: [] as unknown[] }));

// 本文件测开放插件的系统：宿主平台固定成非 Linux，在哪种系统上跑结果都一样（Linux 见 `.host.test`）。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));
vi.mock("./chatHelpers", () => ({ fetchSkillList }));
vi.mock("../../features/plugin-workspace/pluginActivationStore", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../features/plugin-workspace/pluginActivationStore")
  >()),
  usePluginActivationStore: (
    selector: (state: {
      toggleForThread: unknown;
      surfaceAnchors: unknown;
      modes: unknown;
    }) => unknown,
  ) => selector({ toggleForThread, surfaceAnchors: surfaceAnchors.current, modes: modes.current }),
}));
vi.mock("../../features/plugin-window/useOpenPluginWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/plugin-window/useOpenPluginWindows")>()),
  useOpenPluginWindows: () => openWindows.current,
}));
const workspaceState = vi.hoisted(() => ({
  available: [] as unknown[],
  sessions: {} as Record<string, unknown>,
  refresh: vi.fn(async () => {}),
  open: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
}));
vi.mock("../../features/plugin-workspace/pluginWorkspaceStore", () => ({
  // 入口分发（openPluginEntry）经 getState().open 打开面板。
  usePluginWorkspaceStore: Object.assign(
    (selector: (state: typeof workspaceState) => unknown) => selector(workspaceState),
    { getState: () => workspaceState },
  ),
}));
const openPluginWindow = vi.hoisted(() => vi.fn(async () => ({ window_handle: "h" })));
const closePluginWindow = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../platform/pluginWindows", () => ({ openPluginWindow, closePluginWindow }));
vi.mock("../../features/plugin-workspace/pluginWorkspaceLabels", () => ({
  activatableLabel: (plugin: { name: string }) => plugin.name,
  workspaceTitle: (definition: { title: string }) => definition.title,
  pluginLabel: (definition: { title: string }) => definition.title,
}));
vi.mock("../../features/plugin-workspace/usePluginActivation", () => ({
  useActivationThreadKey: () => "thread-1",
  usePluginActivationItems: () => activationItems.current,
}));

import { ChatCapabilityPicker } from "./ChatSkillPluginPickers";
import { pluginLeafId } from "../../stores/workspaceLayoutTree";

/** 打开「能力」弹层，返回右侧插件面板里的两列（已启用、可用）。 */
function openPlugins() {
  fireEvent.click(screen.getByTestId("chat-capability-picker"));
  return within(screen.getByTestId("capability-plugins")).getAllByRole("group");
}

describe("ChatCapabilityPicker · 技能", () => {
  it("打开时读取技能列表，点选后回调技能名并收起", async () => {
    fetchSkillList.mockResolvedValue([{ name: "docx", description: "Word 文档" }]);
    const onPick = vi.fn();
    render(<ChatCapabilityPicker onPickSkill={onPick} />);

    fireEvent.click(screen.getByTestId("chat-capability-picker"));
    const option = await screen.findByRole("option", { name: /docx/ });
    fireEvent.click(option);

    expect(fetchSkillList).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("docx");
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
  });

  it("左边技能、右边插件，两块面板分开", async () => {
    fetchSkillList.mockResolvedValue([]);
    render(<ChatCapabilityPicker onPickSkill={vi.fn()} />);
    fireEvent.click(screen.getByTestId("chat-capability-picker"));
    const panel = await screen.findByTestId("capability-panel");
    expect(panel).toHaveClass("gap-2");
    expect([...panel.children].map((child) => child.getAttribute("data-testid"))).toEqual([
      "capability-skills",
      "capability-plugins",
    ]);
    expect(
      within(screen.getByTestId("capability-skills"))
        .getByRole("group")
        .querySelector(".sd-hover-scroll"),
    ).not.toBeNull();
  });
});

describe("ChatCapabilityPicker · 插件", () => {
  it("点选按需插件写入本对话；常驻插件只展示不可切换", () => {
    fetchSkillList.mockResolvedValue([]);
    activationItems.current = [
      { plugin: { pluginId: "p.ondemand", name: "按需" }, mode: "on_demand", active: true },
      { plugin: { pluginId: "p.resident", name: "常驻插件" }, mode: "resident", active: true },
    ];
    render(<ChatCapabilityPicker onPickSkill={vi.fn()} />);

    const [enabledGroup] = openPlugins();
    const [onDemand, resident] = within(enabledGroup).getAllByRole("option");
    expect(resident).toBeDisabled();
    fireEvent.click(onDemand);

    expect(toggleForThread).toHaveBeenCalledWith("thread-1", "p.ondemand");
  });

  it("已启用与可用插件分段展示，弹层高度有上限", () => {
    fetchSkillList.mockResolvedValue([]);
    activationItems.current = [
      { plugin: { pluginId: "p.idle", name: "未启用" }, mode: "on_demand", active: false },
      { plugin: { pluginId: "p.on", name: "已开" }, mode: "on_demand", active: true },
    ];
    render(<ChatCapabilityPicker onPickSkill={vi.fn()} />);

    const [enabledGroup, availableGroup] = openPlugins();
    expect(enabledGroup.querySelector(".sd-hover-scroll")).not.toBeNull();
    expect(availableGroup.querySelector(".sd-hover-scroll")).not.toBeNull();
    expect(screen.getByTestId("chat-capability-picker")).toHaveTextContent(
      "picker.capability.labelCount",
    );
    expect(within(enabledGroup).getByRole("option")).toHaveTextContent("已开");
    expect(within(availableGroup).getByRole("option")).toHaveTextContent("未启用");
    expect(enabledGroup).toHaveTextContent("picker.plugin.sectionActive");
    expect(enabledGroup.style.height).toContain("18rem");
    expect(screen.getByTestId("plugin-studio-toggle")).toHaveAttribute("role", "switch");
    expect(availableGroup.style.height).toContain("18rem");
  });

  it("工作区插件同样列出：点选开 / 关工作区，弹层保持展开", () => {
    fetchSkillList.mockResolvedValue([]);
    activationItems.current = [];
    const mindmap = { pluginId: "p.mindmap", workspace: { id: "main" }, title: "思维导图" };
    const board = { pluginId: "p.board", workspace: { id: "main" }, title: "3D 图纸工坊" };
    workspaceState.available = [mindmap, board];
    workspaceState.sessions = { [pluginLeafId("p.board", "main")]: {} };
    surfaceAnchors.current = { [pluginLeafId("p.board", "main")]: "thread-1" };
    render(<ChatCapabilityPicker onPickSkill={vi.fn()} />);

    const [enabledGroup, availableGroup] = openPlugins();
    expect(workspaceState.refresh).toHaveBeenCalled();
    fireEvent.click(within(availableGroup).getByRole("option"));
    expect(workspaceState.open).toHaveBeenCalledWith(mindmap, undefined, "thread-1");
    expect(screen.getByTestId("chat-capability-picker")).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(within(enabledGroup).getByRole("option"));
    expect(workspaceState.close).toHaveBeenCalledWith(pluginLeafId("p.board", "main"));
    expect(within(screen.getByTestId("capability-plugins")).getAllByRole("group")).toHaveLength(2);
  });

  it("别的对话打开的工作区不算本对话已启用；点它把锚点转到本对话而不是关掉", () => {
    fetchSkillList.mockResolvedValue([]);
    activationItems.current = [];
    workspaceState.open.mockClear();
    workspaceState.close.mockClear();
    const board = { pluginId: "p.board", workspace: { id: "main" }, title: "3D 图纸工坊" };
    workspaceState.available = [board];
    workspaceState.sessions = { [pluginLeafId("p.board", "main")]: {} };
    surfaceAnchors.current = { [pluginLeafId("p.board", "main")]: "thread-2" };
    render(<ChatCapabilityPicker threadId="thread-1" onPickSkill={vi.fn()} />);

    const [enabledGroup, availableGroup] = openPlugins();
    expect(within(enabledGroup).queryByRole("option")).toBeNull();
    fireEvent.click(within(availableGroup).getByRole("option"));
    expect(workspaceState.open).toHaveBeenCalledWith(board, undefined, "thread-1");
    expect(workspaceState.close).not.toHaveBeenCalled();
  });

  it("launch=window 插件点选开窗，不开面板", () => {
    fetchSkillList.mockResolvedValue([]);
    activationItems.current = [];
    workspaceState.open.mockClear();
    const float = {
      pluginId: "p.float",
      workspace: { id: "float_ui" },
      title: "浮窗",
      launchWindowId: "float_clock",
    };
    workspaceState.available = [float];
    // 已启用与否只看主窗口开没开（它永远没有面板会话）；这里主窗口没开，所以在可用列。
    openWindows.current = [];
    workspaceState.sessions = {};
    surfaceAnchors.current = {};
    render(<ChatCapabilityPicker onPickSkill={vi.fn()} />);

    const [enabledGroup, availableGroup] = openPlugins();
    expect(within(enabledGroup).queryByRole("option")).toBeNull();
    fireEvent.click(within(availableGroup).getByRole("option"));
    expect(openPluginWindow).toHaveBeenCalledWith({
      plugin_id: "p.float",
      window_id: "float_clock",
      user_activated: true,
    });
    expect(workspaceState.open).not.toHaveBeenCalled();
  });

  const floatPlugin = {
    pluginId: "p.float",
    workspace: { id: "float_ui" },
    title: "浮窗",
    launchWindowId: "float_clock",
  };
  const floatWindow = {
    window_handle: "handle-1",
    plugin_id: "p.float",
    window_id: "float_clock",
    title: "浮窗",
    taskbar: true,
    always_on_top: false,
  };

  it("主窗口开着时外置窗口插件在已启用列，点它按句柄关窗", () => {
    fetchSkillList.mockResolvedValue([]);
    activationItems.current = [];
    openPluginWindow.mockClear();
    closePluginWindow.mockClear();
    workspaceState.available = [floatPlugin];
    workspaceState.sessions = {};
    surfaceAnchors.current = {};
    modes.current = {};
    openWindows.current = [floatWindow];
    render(<ChatCapabilityPicker onPickSkill={vi.fn()} />);

    const [enabledGroup, availableGroup] = openPlugins();
    expect(within(availableGroup).queryByRole("option")).toBeNull();
    const row = within(enabledGroup).getByRole("option");
    expect(row).toHaveAttribute("title", "picker.plugin.closeWindow");
    fireEvent.click(row);
    expect(closePluginWindow).toHaveBeenCalledWith({ window_handle: "handle-1" });
    expect(openPluginWindow).not.toHaveBeenCalled();
  });

  it("主窗口关着时点它开窗；常驻的外置窗口插件带常驻标记", () => {
    fetchSkillList.mockResolvedValue([]);
    activationItems.current = [];
    openPluginWindow.mockClear();
    closePluginWindow.mockClear();
    workspaceState.available = [floatPlugin];
    workspaceState.sessions = {};
    surfaceAnchors.current = {};
    modes.current = { "p.float": "resident" };
    openWindows.current = [];
    render(<ChatCapabilityPicker onPickSkill={vi.fn()} />);

    const [, availableGroup] = openPlugins();
    const row = within(availableGroup).getByRole("option");
    expect(row).toHaveAttribute("title", "picker.plugin.openWindow");
    expect(row).toHaveTextContent("picker.plugin.windowResident");
    expect(row).not.toBeDisabled();
    fireEvent.click(row);
    expect(openPluginWindow).toHaveBeenCalledWith({
      plugin_id: "p.float",
      window_id: "float_clock",
      user_activated: true,
    });
    expect(closePluginWindow).not.toHaveBeenCalled();
  });
});
