import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "../../../generated/commands";
import {
  WORKSPACE_PANE_KIND,
  WORKSPACE_SPLIT_DIRECTION,
  collectEditorPaneIds,
  collectLeafIds,
  collectPluginLeafIds,
  editorLeafId,
  makeWorkspaceLeaf,
  pluginLeafId,
  type WorkspaceNode,
} from "../../../stores/workspaceLayoutTree";
import { usePluginWorkspaceStore } from "../../plugin-workspace/pluginWorkspaceStore";
import { exportWorkspaceJson } from "../actions/themeLayoutActions";
import { layoutRevisionOf, type ThemeLayoutSnapshot } from "./themeLayout";
import { buildThemeWorkspaceSnapshot, withOpenPlugins } from "./themeWorkspace";

vi.mock("../../../platform/invoke", () => ({
  invokeCommand: vi.fn().mockResolvedValue(undefined),
  CommandError: { is: () => false },
}));

const NOTES = pluginLeafId("notes", "main");
const CHARTS = pluginLeafId("charts", "main");
const HIDDEN = { file: false, conversation: false, editor: false, terminal: true };

const row = (a: WorkspaceNode, b: WorkspaceNode, ratio = 0.5): WorkspaceNode => ({
  type: "split",
  direction: WORKSPACE_SPLIT_DIRECTION.ROW,
  ratio,
  children: [a, b],
});
const leaf = makeWorkspaceLeaf;

/** 用户当前布局：文件 | 编辑器(pane-a) | 对话 | 终端，外加一个插件。 */
function currentSnapshot(plugins: string[] = []): ThemeLayoutSnapshot {
  let root = row(
    leaf(WORKSPACE_PANE_KIND.FILE),
    row(leaf(editorLeafId("pane-a")), row(leaf("conversation"), leaf("terminal"))),
  );
  for (const plugin of plugins) root = row(root, leaf(plugin));
  return { root, tabKindPane: { browser: "pane-a" }, hidden: HIDDEN };
}

function setSessions(leafIds: string[]): void {
  const sessions = Object.fromEntries(leafIds.map((id) => [id, {}]));
  usePluginWorkspaceStore.setState({
    sessions: sessions as ReturnType<typeof usePluginWorkspaceStore.getState>["sessions"],
  });
}

/** 宿主规范化后的主题摆放：两个编辑器、一个插件位，隐藏文件区。 */
const THEME_WORKSPACE = {
  root: {
    type: "split",
    direction: "row",
    ratio: 0.3,
    children: [
      { type: "leaf", kind: "editor", leafId: "editor:pane-theme-11111111" },
      {
        type: "split",
        direction: "column",
        ratio: 0.6,
        children: [
          { type: "leaf", kind: "conversation", leafId: "conversation" },
          {
            type: "split",
            direction: "row",
            ratio: 0.5,
            children: [
              { type: "leaf", kind: "pluginSlot", leafId: "pluginSlot" },
              { type: "leaf", kind: "editor", leafId: "editor:pane-theme-22222222" },
            ],
          },
        ],
      },
    ],
  },
  tabKindPane: {},
  hidden: { file: true, conversation: "x" },
} as JsonValue;

beforeEach(() => setSessions([]));

describe("buildThemeWorkspaceSnapshot", () => {
  it("reuses current editor panes, fills the plugin slot and keeps other plugins open", () => {
    setSessions([NOTES, CHARTS]);
    const snapshot = buildThemeWorkspaceSnapshot(THEME_WORKSPACE, currentSnapshot([NOTES]));
    expect(snapshot).not.toBeNull();
    const root = snapshot!.root;
    expect(collectEditorPaneIds(root)).toEqual(["pane-a", "pane-theme-22222222"]);
    expect([...collectPluginLeafIds(root)].sort()).toEqual([CHARTS, NOTES]);
    // 已经在树上的插件进插件位（紧挨主题的第二个编辑器左侧），另一个挂在第一个编辑器右侧。
    const leaves = collectLeafIds(root);
    expect(leaves.indexOf(NOTES) + 1).toBe(leaves.indexOf("editor:pane-theme-22222222"));
    expect(leaves.indexOf(CHARTS)).toBe(leaves.indexOf(editorLeafId("pane-a")) + 1);
    expect(collectLeafIds(root)).not.toContain("plugin:__theme-slot__::slot");
    // 主题没摆文件区、终端：照常补上。
    expect(collectLeafIds(root)).toEqual(expect.arrayContaining(["file", "terminal"]));
    expect(snapshot!.tabKindPane).toEqual({ browser: "pane-a" });
    expect(snapshot!.hidden).toEqual({ ...HIDDEN, file: true });
  });

  it("drops the plugin slot when no plugin is open", () => {
    const snapshot = buildThemeWorkspaceSnapshot(THEME_WORKSPACE, currentSnapshot());
    expect(collectPluginLeafIds(snapshot!.root)).toEqual([]);
  });

  it("rejects malformed workspaces", () => {
    expect(buildThemeWorkspaceSnapshot(null, currentSnapshot())).toBeNull();
    expect(buildThemeWorkspaceSnapshot({ root: { type: "nope" } }, currentSnapshot())).toBeNull();
  });
});

describe("withOpenPlugins", () => {
  it("removes closed plugins and attaches newly opened ones next to the first editor", () => {
    const backup = currentSnapshot([NOTES]).root;
    const root = withOpenPlugins(backup, [CHARTS]);
    expect(collectPluginLeafIds(root)).toEqual([CHARTS]);
    const leaves = collectLeafIds(root);
    expect(leaves.indexOf(CHARTS)).toBe(leaves.indexOf(editorLeafId("pane-a")) + 1);
  });
});

describe("layout revision and export", () => {
  it("hash ignores object key order", () => {
    expect(layoutRevisionOf({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(
      layoutRevisionOf({ b: [1, { d: 3, c: 2 }], a: 1 }),
    );
    expect(layoutRevisionOf({ a: 1 })).not.toBe(layoutRevisionOf({ a: 2 }));
  });

  it("export turns plugins into a single slot and clamps ratios", () => {
    const text = JSON.stringify(exportWorkspaceJson(currentSnapshot([NOTES, CHARTS])));
    expect(text.match(/"pluginSlot"/g)).toHaveLength(1);
    expect(text).not.toContain("plugin:");
    const snapshot = currentSnapshot([NOTES]);
    snapshot.root = { ...snapshot.root, ratio: 0.95 } as WorkspaceNode;
    const json = exportWorkspaceJson(snapshot) as { root: { ratio: number }; hidden: unknown };
    expect(json.root.ratio).toBe(0.9);
    expect(json.hidden).toEqual(HIDDEN);
  });
});
