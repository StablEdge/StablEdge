import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginRecord } from "../../generated/commands";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { WORKSPACE_PANE_KIND, pluginLeafId } from "../../stores/workspaceLayoutTree";
import { launchWindowIdFromManifest } from "./pluginLaunchWindow";
import { mapAvailablePluginWorkspaces, usePluginWorkspaceStore } from "./pluginWorkspaceStore";

const listPluginRecords = vi.hoisted(() => vi.fn());
const openPluginWorkspace = vi.hoisted(() => vi.fn());

vi.mock("../../platform/pluginWorkspace", () => ({
  listPluginRecords,
  openPluginWorkspace,
  closePluginWorkspace: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../platform/pluginWorkers", () => ({
  listResidentPlugins: vi.fn(() => Promise.resolve([])),
  setPluginResident: vi.fn(() => Promise.resolve()),
}));

const WORKSPACE = {
  id: "float_ui",
  title: "Float",
  entrypoint: "payload/ui/index.html",
  bridge_version: "1.0",
  allowed_placements: ["replace_editor"],
  default_placement: "replace_editor",
};

type WindowFixture = Record<string, unknown>;

function windowFixture(id: string, extra: WindowFixture = {}): WindowFixture {
  return { id, workspace: "float_ui", ...extra };
}

function manifestWithWindows(windows: WindowFixture[]) {
  return {
    schema_version: 3,
    contributions: { workspaces: [WORKSPACE], windows },
  };
}

function manifest(launch?: string) {
  return manifestWithWindows([
    windowFixture("float_clock", launch === undefined ? {} : { launch }),
  ]);
}

function record(pluginId: string, launch?: string): PluginRecord {
  return {
    plugin_id: pluginId,
    version: "1.0.0",
    source: "test",
    status: "enabled",
    manifest: {
      plugin_id: pluginId,
      name: pluginId,
      version: "1.0.0",
      minimum_app_version: "0.3.6",
      platforms: ["windows-x86_64"],
      files: {},
      publisher: "Test",
      signature: "test",
      ...manifest(launch),
    },
    permissions: [],
    granted_permissions: ["ui.workspace"],
    installed_at: 0,
    updated_at: 0,
  } as unknown as PluginRecord;
}

const WEB_CONTENT = { kind: "web_allowlist", url: "https://a.example.com/" };

// 宿主有一份 Rust 版判定（常驻随启动要用），用例表逐条对应
// `src-tauri/src/plugin/window/main_window_tests.rs`；改这张表时同步改那边。
describe("launchWindowIdFromManifest：按 workspace 判定主窗口", () => {
  it.each<[string, WindowFixture[], string | null]>([
    ["规则 1：launch=window 是主窗口", [windowFixture("a", { launch: "window" })], "a"],
    [
      "规则 1：launch=window 压过排在前面的隐式候选",
      [windowFixture("a"), windowFixture("b", { launch: "window" })],
      "b",
    ],
    ["规则 2：launch=panel 保留面板", [windowFixture("a", { launch: "panel" })], null],
    [
      "规则 2：panel 压过隐式规则（其它窗口没写 launch 也不当主窗口）",
      [windowFixture("a"), windowFixture("b", { launch: "panel" })],
      null,
    ],
    ["规则 3：没写 launch 的单实例窗口是主窗口", [windowFixture("a")], "a"],
    ["规则 3：显式 launch=workspace 等同缺省", [windowFixture("a", { launch: "workspace" })], "a"],
    [
      "规则 3：显式 single_instance=true 同样算",
      [windowFixture("a", { single_instance: true })],
      "a",
    ],
    ["规则 3：多个候选取清单顺序第一个", [windowFixture("a"), windowFixture("b")], "a"],
    [
      "规则 3：跳过非单实例窗口，取下一个候选",
      [windowFixture("a", { single_instance: false }), windowFixture("b")],
      "b",
    ],
    [
      "规则 3：跳过带 content 的网页窗口，取下一个候选",
      [windowFixture("a", { content: WEB_CONTENT }), windowFixture("b")],
      "b",
    ],
    [
      "规则 4：只有非单实例窗口时是普通面板",
      [windowFixture("a", { single_instance: false })],
      null,
    ],
    ["规则 4：只有网页窗口时是普通面板", [windowFixture("a", { content: WEB_CONTENT })], null],
    ["规则 4：没有锚定本 workspace 的窗口", [windowFixture("a", { workspace: "other" })], null],
    ["规则 4：没有窗口", [], null],
  ])("%s", (_name, windows, expected) => {
    expect(launchWindowIdFromManifest(manifestWithWindows(windows), "float_ui")).toBe(expected);
  });

  it("只看锚定本 workspace 的窗口；manifest 缺字段时返回 null", () => {
    expect(launchWindowIdFromManifest(manifest("window"), "other")).toBeNull();
    expect(launchWindowIdFromManifest(manifest(), "other")).toBeNull();
    expect(launchWindowIdFromManifest(null, "float_ui")).toBeNull();
    expect(launchWindowIdFromManifest({ contributions: {} }, "float_ui")).toBeNull();
    expect(launchWindowIdFromManifest({ contributions: { windows: "x" } }, "float_ui")).toBeNull();
  });

  it("目录映射把 launchWindowId 填进 AvailablePluginWorkspace", () => {
    const available = mapAvailablePluginWorkspaces([
      record("p.window", "window"),
      record("p.implicit"),
      record("p.panel", "panel"),
    ]);
    expect(available.map((item) => [item.pluginId, item.launchWindowId])).toEqual([
      ["p.window", "float_clock"],
      ["p.implicit", "float_clock"],
      ["p.panel", null],
    ]);
  });
});

describe("store 窄守卫：有主窗口的 workspace 不渲染为面板", () => {
  beforeEach(() => {
    openPluginWorkspace.mockReset();
    usePluginWorkspaceStore.setState({ sessions: {}, recoveries: {}, focusedLeafId: null });
  });

  it.each<[string, string, string | undefined]>([
    ["launch=window", "p.window", "window"],
    ["没写 launch 的隐式主窗口", "p.implicit", undefined],
  ])("open 直接返回 null，不建会话、不挂布局（%s）", async (_name, pluginId, launch) => {
    const [definition] = mapAvailablePluginWorkspaces([record(pluginId, launch)]);
    await expect(usePluginWorkspaceStore.getState().open(definition)).resolves.toBeNull();
    expect(openPluginWorkspace).not.toHaveBeenCalled();
    expect(usePluginWorkspaceStore.getState().sessions).toEqual({});
    expect(useWorkspaceLayoutStore.getState().pluginLeafIds).not.toContain(
      pluginLeafId(pluginId, "float_ui"),
    );
  });

  it("恢复布局时剪掉旧版本记下的位置，不重开会话；普通面板照常恢复", async () => {
    const windowLeaf = pluginLeafId("p.window", "float_ui");
    const implicitLeaf = pluginLeafId("p.implicit", "float_ui");
    const panelLeaf = pluginLeafId("p.panel", "float_ui");
    openPluginWorkspace.mockResolvedValue({
      plugin_id: "p.panel",
      workspace_id: "float_ui",
      instance_id: "i-panel",
    });
    const layout = useWorkspaceLayoutStore.getState();
    layout.attachPluginLeaf(windowLeaf, { anchorLeafId: WORKSPACE_PANE_KIND.CONVERSATION });
    layout.attachPluginLeaf(implicitLeaf, { anchorLeafId: WORKSPACE_PANE_KIND.CONVERSATION });
    layout.attachPluginLeaf(panelLeaf, { anchorLeafId: WORKSPACE_PANE_KIND.CONVERSATION });
    listPluginRecords.mockResolvedValue([
      record("p.window", "window"),
      record("p.implicit"),
      record("p.panel", "panel"),
    ]);

    await usePluginWorkspaceStore.getState().refresh();

    const leafIds = useWorkspaceLayoutStore.getState().pluginLeafIds;
    expect(leafIds).not.toContain(windowLeaf);
    expect(leafIds).not.toContain(implicitLeaf);
    expect(leafIds).toContain(panelLeaf);
    expect(openPluginWorkspace).toHaveBeenCalledTimes(1);
    expect(openPluginWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ plugin_id: "p.panel" }),
    );
    expect(usePluginWorkspaceStore.getState().sessions[windowLeaf]).toBeUndefined();
    expect(usePluginWorkspaceStore.getState().sessions[implicitLeaf]).toBeUndefined();
  });
});
