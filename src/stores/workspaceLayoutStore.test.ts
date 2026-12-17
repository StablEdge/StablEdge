import { beforeEach, describe, expect, it, vi } from "vitest";

const prefs = vi.hoisted(() => ({
  set: vi.fn(),
  values: {} as Record<string, string | undefined>,
  loaded: false,
}));

vi.mock("./uiPreferencesStore", () => ({
  useUiPreferences: {
    getState: () => prefs,
    subscribe: () => () => {},
  },
}));

import {
  PREF_KEY_CHAT_WORKSPACE_LAYOUT,
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../components/Layout/layoutPrefs";
import { EDITOR_MAX_PANES } from "../components/editor/constants";
import { __resetWorkspaceLayoutForTests, useWorkspaceLayoutStore } from "./workspaceLayoutStore";
import { serializeWorkspaceLayout } from "./workspaceLayoutPrefs";
import {
  WORKSPACE_DROP_EDGE,
  WORKSPACE_SPLIT_DIRECTION,
  collectLeafIds,
  editorLeafId,
  makeWorkspaceLeaf,
  type WorkspaceNode,
} from "./workspaceLayoutTree";

const store = () => useWorkspaceLayoutStore.getState();

/** 最近一次落库的布局树（动作是否持久化的唯一观测点）。 */
function persistedRoot(): WorkspaceNode | null {
  const calls = prefs.set.mock.calls.filter(([key]) => key === PREF_KEY_CHAT_WORKSPACE_LAYOUT);
  const last = calls[calls.length - 1];
  return last ? JSON.parse(last[1] as string).root : null;
}

beforeEach(() => {
  prefs.set.mockClear();
  prefs.values = {};
  __resetWorkspaceLayoutForTests();
});

describe("hydrate", () => {
  it("偏好回读后装载真实布局，且只装载一次", () => {
    const stored: WorkspaceNode = {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
      ratio: 0.4,
      children: [
        makeWorkspaceLeaf("conversation"),
        {
          type: "split",
          direction: WORKSPACE_SPLIT_DIRECTION.ROW,
          ratio: 0.5,
          children: [
            makeWorkspaceLeaf("file"),
            {
              type: "split",
              direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
              ratio: 0.5,
              children: [
                makeWorkspaceLeaf(editorLeafId("pane-root")),
                makeWorkspaceLeaf("terminal"),
              ],
            },
          ],
        },
      ],
    };
    prefs.values = { [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: serializeWorkspaceLayout(stored) };

    store().hydrate();
    expect(store().root).toEqual(stored);

    // 第二次装载不该把用户此后的改动冲掉。
    store().moveLeaf("file", "conversation", WORKSPACE_DROP_EDGE.TOP);
    const afterMove = store().root;
    store().hydrate();
    expect(store().root).toBe(afterMove);
  });

  it("新用户装载时写入仅对话显隐，不覆盖已有布局树用户", () => {
    store().hydrate();
    const hidden = Object.fromEntries(
      prefs.set.mock.calls.filter(([key]) =>
        [
          PREF_KEY_FILE_PANEL_HIDDEN,
          PREF_KEY_CONVERSATION_HIDDEN,
          PREF_KEY_EDITOR_PANEL_HIDDEN,
          PREF_KEY_TERMINAL_PANEL_HIDDEN,
        ].includes(key as string),
      ),
    );
    expect(hidden).toEqual({
      [PREF_KEY_FILE_PANEL_HIDDEN]: "1",
      [PREF_KEY_CONVERSATION_HIDDEN]: "0",
      [PREF_KEY_EDITOR_PANEL_HIDDEN]: "1",
      [PREF_KEY_TERMINAL_PANEL_HIDDEN]: "1",
    });
  });

  it("已有布局树的老用户装载时不改写显隐", () => {
    prefs.values = {
      [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: serializeWorkspaceLayout(makeWorkspaceLeaf("conversation")),
    };
    store().hydrate();
    expect(
      prefs.set.mock.calls.some(
        ([key]) =>
          String(key).includes("PanelHidden") || String(key).includes("conversationHidden"),
      ),
    ).toBe(false);
  });
});

describe("splitEditorPane", () => {
  it("拆分出的新分屏进入布局树，并按视觉顺序出现在分屏列表里", () => {
    const created = store().splitEditorPane("pane-root", WORKSPACE_SPLIT_DIRECTION.COLUMN);
    expect(created).toBeTruthy();
    expect(store().editorPaneIds).toEqual(["pane-root", created]);
    expect(collectLeafIds(store().root)).toContain(editorLeafId(created!));
  });

  it("newFirst 时新分屏落在源分屏前侧", () => {
    const created = store().splitEditorPane("pane-root", WORKSPACE_SPLIT_DIRECTION.ROW, true);
    expect(store().editorPaneIds).toEqual([created, "pane-root"]);
  });

  it("源分屏不在树上、或已达分屏上限时不拆分", () => {
    expect(store().splitEditorPane("nope", WORKSPACE_SPLIT_DIRECTION.ROW)).toBeNull();
    let last = "pane-root";
    for (let i = 1; i < EDITOR_MAX_PANES; i++) {
      last = store().splitEditorPane(last, WORKSPACE_SPLIT_DIRECTION.ROW)!;
      expect(last).toBeTruthy();
    }
    expect(store().editorPaneIds).toHaveLength(EDITOR_MAX_PANES);
    expect(store().splitEditorPane(last, WORKSPACE_SPLIT_DIRECTION.ROW)).toBeNull();
  });

  it("拆分结果会落库", () => {
    const created = store().splitEditorPane("pane-root", WORKSPACE_SPLIT_DIRECTION.ROW);
    expect(collectLeafIds(persistedRoot()!)).toContain(editorLeafId(created!));
  });
});

describe("closeEditorPane", () => {
  it("关掉一个分屏后它从树上消失", () => {
    const created = store().splitEditorPane("pane-root", WORKSPACE_SPLIT_DIRECTION.ROW)!;
    store().closeEditorPane(created);
    expect(store().editorPaneIds).toEqual(["pane-root"]);
  });

  it("只剩一个分屏、或分屏不存在时什么都不做", () => {
    const before = store().root;
    store().closeEditorPane("pane-root");
    store().closeEditorPane("nope");
    expect(store().root).toBe(before);
    expect(prefs.set).not.toHaveBeenCalled();
  });
});

describe("moveLeaf", () => {
  it("单个编辑器分屏可以挪到文件区下方，另一个分屏留在原处", () => {
    const created = store().splitEditorPane("pane-root", WORKSPACE_SPLIT_DIRECTION.ROW)!;
    store().moveLeaf(editorLeafId(created), "file", WORKSPACE_DROP_EDGE.BOTTOM);
    expect(collectLeafIds(store().root)).toEqual([
      "file",
      editorLeafId(created),
      editorLeafId("pane-root"),
      "terminal",
      "conversation",
    ]);
  });

  it("无效移动不落库也不换引用", () => {
    const before = store().root;
    store().moveLeaf("file", "file", WORKSPACE_DROP_EDGE.LEFT);
    store().moveLeaf("file", "nope", WORKSPACE_DROP_EDGE.LEFT);
    expect(store().root).toBe(before);
    expect(prefs.set).not.toHaveBeenCalled();
  });
});

describe("插件叶子", () => {
  const pluginA = "plugin:demo::main";
  const pluginB = "plugin:other::panel";

  it("挂在锚点旁边，不顶掉任何叶子", () => {
    store().attachPluginLeaf(pluginA, { anchorLeafId: "file" });
    expect(store().pluginLeafIds).toEqual([pluginA]);
    expect(collectLeafIds(store().root)).toEqual([
      "file",
      pluginA,
      editorLeafId("pane-root"),
      "terminal",
      "conversation",
    ]);
  });

  it("位置写进偏好：重启后仍能按原位恢复", () => {
    store().attachPluginLeaf(pluginA, { anchorLeafId: "file" });
    expect(prefs.set).toHaveBeenCalled();
    expect(collectLeafIds(persistedRoot()!)).toContain(pluginA);
  });

  it("同一 leaf 再挂一次是 no-op，树上不会出现两块", () => {
    store().attachPluginLeaf(pluginA, { anchorLeafId: "file" });
    const before = store().root;
    store().attachPluginLeaf(pluginA, { anchorLeafId: "conversation", newFirst: true });
    expect(store().root).toBe(before);
  });

  it("不同插件可以同时挂多块", () => {
    store().attachPluginLeaf(pluginA, { anchorLeafId: "file" });
    store().attachPluginLeaf(pluginB, { anchorLeafId: "conversation", newFirst: true });
    expect(store().pluginLeafIds).toEqual([pluginA, pluginB]);
    expect(collectLeafIds(store().root)).toContain(pluginA);
    expect(collectLeafIds(store().root)).toContain(pluginB);
  });

  it("锚点不在树上时退回对话区", () => {
    store().attachPluginLeaf(pluginA, { anchorLeafId: "nope" });
    expect(collectLeafIds(store().root)).toEqual([
      "file",
      editorLeafId("pane-root"),
      "terminal",
      "conversation",
      pluginA,
    ]);
  });

  it("摘掉后树恢复原状", () => {
    const before = store().root;
    store().attachPluginLeaf(pluginA, { anchorLeafId: "file" });
    store().detachPluginLeaf(pluginA);
    expect(store().root).toEqual(before);
    expect(store().pluginLeafIds).toEqual([]);
  });

  it("detachAllPluginLeaves 一次摘掉全部", () => {
    store().attachPluginLeaf(pluginA, { anchorLeafId: "file" });
    store().attachPluginLeaf(pluginB, { anchorLeafId: "conversation" });
    store().detachAllPluginLeaves();
    expect(store().pluginLeafIds).toEqual([]);
    expect(collectLeafIds(store().root)).toEqual([
      "file",
      editorLeafId("pane-root"),
      "terminal",
      "conversation",
    ]);
  });
});

describe("adoptLegacyEditorSplits", () => {
  const legacy: WorkspaceNode = {
    type: "split",
    direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
    ratio: 0.6,
    children: [
      makeWorkspaceLeaf(editorLeafId("pane-root")),
      makeWorkspaceLeaf(editorLeafId("pane-old")),
    ],
  };

  it("把旧的编辑器内部分屏嫁接到编辑器叶子原来的位置上", () => {
    store().adoptLegacyEditorSplits(legacy);
    expect(collectLeafIds(store().root)).toEqual([
      "file",
      editorLeafId("pane-root"),
      editorLeafId("pane-old"),
      "terminal",
      "conversation",
    ]);
    expect(persistedRoot()).toEqual(store().root);
  });

  it("用户升级后已经自己拆过分屏时不再嫁接", () => {
    store().splitEditorPane("pane-root", WORKSPACE_SPLIT_DIRECTION.ROW);
    prefs.set.mockClear();
    const before = store().root;
    store().adoptLegacyEditorSplits(legacy);
    expect(store().root).toBe(before);
    expect(prefs.set).not.toHaveBeenCalled();
  });
});
