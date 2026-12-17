import { describe, expect, it } from "vitest";
import {
  PREF_KEY_CHAT_WORKSPACE_LAYOUT,
  PREF_KEY_CHAT_WORKSPACE_ORDER,
} from "../components/Layout/layoutPrefs";
import {
  parseLegacyEditorSplitRoot,
  parseWorkspaceLayout,
  readWorkspaceLayout,
  serializeWorkspaceLayout,
  isFreshChatWorkspacePrefs,
  type PrefValues,
} from "./workspaceLayoutPrefs";
import {
  WORKSPACE_SPLIT_DIRECTION,
  collectEditorPaneIds,
  collectLeafIds,
  defaultWorkspaceLayout,
  editorLeafId,
  makeWorkspaceLeaf,
  pluginLeafId,
  type WorkspaceNode,
} from "./workspaceLayoutTree";

const EDITOR = editorLeafId("pane-root");

const stacked: WorkspaceNode = {
  type: "split",
  direction: WORKSPACE_SPLIT_DIRECTION.ROW,
  ratio: 0.25,
  children: [
    makeWorkspaceLeaf("file"),
    {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
      ratio: 0.6,
      children: [
        makeWorkspaceLeaf("conversation"),
        {
          type: "split",
          direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
          ratio: 0.68,
          children: [makeWorkspaceLeaf(EDITOR), makeWorkspaceLeaf("terminal")],
        },
      ],
    },
  ],
};

const values = (over: Record<string, string> = {}): PrefValues => over;

describe("parseWorkspaceLayout", () => {
  it("拒绝重复叶子、非法方向与不认识的叶子", () => {
    const dup = {
      type: "split",
      direction: "row",
      ratio: 0.5,
      children: [
        { type: "leaf", leafId: "file" },
        { type: "leaf", leafId: "file" },
      ],
    };
    expect(parseWorkspaceLayout(dup)).toBeNull();
    expect(
      parseWorkspaceLayout({ type: "split", direction: "diagonal", ratio: 0.5, children: [] }),
    ).toBeNull();
    expect(parseWorkspaceLayout({ type: "leaf", leafId: "nope" })).toBeNull();
    expect(parseWorkspaceLayout(null)).toBeNull();
  });

  it("接受 v1 里 `paneId` 字段名的老快照", () => {
    expect(parseWorkspaceLayout({ type: "leaf", paneId: "conversation" })).toEqual(
      makeWorkspaceLeaf("conversation"),
    );
  });

  it("夹取越界比例", () => {
    const parsed = parseWorkspaceLayout({
      type: "split",
      direction: "column",
      ratio: 9,
      children: [
        { type: "leaf", leafId: "file" },
        { type: "leaf", leafId: "conversation" },
      ],
    });
    expect(parsed?.type === "split" && parsed.ratio).toBe(0.95);
  });
});

describe("readWorkspaceLayout", () => {
  it("原样读回存下的嵌套排布（含上下分栏）", () => {
    const stored = values({ [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: serializeWorkspaceLayout(stacked) });
    expect(readWorkspaceLayout(stored)).toEqual(stacked);
  });

  it("完全没有偏好时用默认布局", () => {
    expect(readWorkspaceLayout(values())).toEqual(defaultWorkspaceLayout("pane-root"));
  });

  it("没有布局树、旧顺序和显隐键时视为新用户", () => {
    expect(isFreshChatWorkspacePrefs(values())).toBe(true);
    expect(
      isFreshChatWorkspacePrefs(
        values({ [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: serializeWorkspaceLayout(stacked) }),
      ),
    ).toBe(false);
  });

  it("新键损坏时退回旧偏好迁移而不是直接崩", () => {
    const stored = values({
      [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: "{ not json",
      [PREF_KEY_CHAT_WORKSPACE_ORDER]: JSON.stringify({
        version: 1,
        order: ["editor", "conversation", "file"],
      }),
    });
    expect(collectLeafIds(readWorkspaceLayout(stored))).toEqual([
      EDITOR,
      "terminal",
      "conversation",
      "file",
    ]);
  });

  it("从旧版顺序 + 像素宽迁移出等价的横排树", () => {
    const stored = values({
      [PREF_KEY_CHAT_WORKSPACE_ORDER]: JSON.stringify({
        version: 1,
        order: ["conversation", "file", "editor"],
      }),
      "layout.chatPane.windowed.projectFiles": "300",
      "layout.chatPane.windowed.conversation": "600",
      "layout.chatPane.windowed.editor": "500",
    });
    const root = readWorkspaceLayout(stored);
    expect(collectLeafIds(root)).toEqual(["conversation", "file", EDITOR, "terminal"]);
    // 对话区占 600 / 1400，与迁移前的像素比例一致。
    expect(root.type === "split" && root.ratio).toBeCloseTo(600 / 1400);
  });

  it("插件叶子与常驻工作区一同落库，读回时保留位置", () => {
    const withPlugin: WorkspaceNode = {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.3,
      children: [
        {
          type: "split",
          direction: WORKSPACE_SPLIT_DIRECTION.ROW,
          ratio: 0.5,
          children: [makeWorkspaceLeaf("file"), makeWorkspaceLeaf(pluginLeafId("demo", "main"))],
        },
        {
          type: "split",
          direction: WORKSPACE_SPLIT_DIRECTION.ROW,
          ratio: 0.5,
          children: [makeWorkspaceLeaf("conversation"), makeWorkspaceLeaf(EDITOR)],
        },
      ],
    };
    const serialized = serializeWorkspaceLayout(withPlugin);
    expect(serialized).toContain("plugin:demo::main");

    const stored = values({
      [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: serialized,
    });
    expect(collectLeafIds(readWorkspaceLayout(stored))).toEqual([
      "file",
      "plugin:demo::main",
      "conversation",
      EDITOR,
      "terminal",
    ]);
  });

  it("存下的树缺内容时补齐，其余排布保持不变", () => {
    const partial: WorkspaceNode = {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
      ratio: 0.5,
      children: [makeWorkspaceLeaf("conversation"), makeWorkspaceLeaf(EDITOR)],
    };
    const stored = values({ [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: serializeWorkspaceLayout(partial) });
    expect(collectLeafIds(readWorkspaceLayout(stored))).toEqual([
      "conversation",
      EDITOR,
      "terminal",
      "file",
    ]);
  });

  it("把 v2 代码布局的终端专属编辑器叶子原位迁移为独立终端工作区", () => {
    const legacy = {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
      ratio: 0.7,
      children: [makeWorkspaceLeaf(EDITOR), makeWorkspaceLeaf(editorLeafId("pane-terminal"))],
    } satisfies WorkspaceNode;
    const stored = values({ [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: serializeWorkspaceLayout(legacy) });
    const root = readWorkspaceLayout(stored);
    expect(collectLeafIds(root)).toContain("terminal");
    expect(collectEditorPaneIds(root)).toEqual(["pane-root"]);
  });
});

describe("parseLegacyEditorSplitRoot", () => {
  it("把旧的编辑器内部分屏树换成由编辑器叶子组成的子树", () => {
    const legacy = {
      type: "split",
      direction: "column",
      ratio: 0.4,
      children: [
        { type: "leaf", paneId: "pane-root" },
        { type: "leaf", paneId: "pane-2" },
      ],
    };
    const parsed = parseLegacyEditorSplitRoot(legacy);
    expect(parsed && collectEditorPaneIds(parsed)).toEqual(["pane-root", "pane-2"]);
    expect(parsed?.type === "split" && parsed.direction).toBe(WORKSPACE_SPLIT_DIRECTION.COLUMN);
    expect(parsed?.type === "split" && parsed.ratio).toBeCloseTo(0.4);
  });

  it("只有一个分屏的旧树没有信息量，不做嫁接", () => {
    expect(parseLegacyEditorSplitRoot({ type: "leaf", paneId: "pane-root" })).toBeNull();
    expect(parseLegacyEditorSplitRoot(undefined)).toBeNull();
  });
});
