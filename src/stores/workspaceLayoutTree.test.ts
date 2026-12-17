import { describe, expect, it } from "vitest";
import {
  WORKSPACE_DROP_EDGE,
  WORKSPACE_SPLIT_DIRECTION,
  collectEditorPaneIds,
  collectLeafIds,
  defaultWorkspaceLayout,
  editorLeafId,
  editorPaneIdOf,
  ensureRequiredLeaves,
  isResidentPaneKind,
  leafKindOf,
  makeWorkspaceLeaf,
  moveLeaf,
  pluginLeafId,
  pluginLeafRefOf,
  projectVisibleLayout,
  removeLeaf,
  rowLayoutFromWeights,
  setRatioAtPath,
  splitLeafSided,
  swapLeaves,
  withoutPluginLeaves,
  type WorkspaceNode,
} from "./workspaceLayoutTree";

const row = (ratio: number, first: WorkspaceNode, second: WorkspaceNode): WorkspaceNode => ({
  type: "split",
  direction: WORKSPACE_SPLIT_DIRECTION.ROW,
  ratio,
  children: [first, second],
});

const column = (ratio: number, first: WorkspaceNode, second: WorkspaceNode): WorkspaceNode => ({
  type: "split",
  direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
  ratio,
  children: [first, second],
});

const file = makeWorkspaceLeaf("file");
const conversation = makeWorkspaceLeaf("conversation");
const editor = makeWorkspaceLeaf(editorLeafId("pane-a"));
const editorB = makeWorkspaceLeaf(editorLeafId("pane-b"));

describe("叶子标识", () => {
  it("编辑器叶子带上分屏组 id，其余两类就是种类名本身", () => {
    expect(leafKindOf("file")).toBe("file");
    expect(leafKindOf("conversation")).toBe("conversation");
    expect(leafKindOf(editorLeafId("pane-a"))).toBe("editor");
    expect(editorPaneIdOf(editorLeafId("pane-a"))).toBe("pane-a");
    expect(editorPaneIdOf("file")).toBeNull();
  });

  it("插件叶子带上插件与工作区 id，且不算常驻工作区", () => {
    const leaf = pluginLeafId("demo", "main");
    expect(leafKindOf(leaf)).toBe("plugin");
    expect(pluginLeafRefOf(leaf)).toEqual({ pluginId: "demo", workspaceId: "main" });
    expect(pluginLeafRefOf(editorLeafId("pane-a"))).toBeNull();
    expect(isResidentPaneKind(leafKindOf(leaf))).toBe(false);
    expect(isResidentPaneKind(leafKindOf("file"))).toBe(true);
  });

  it("识别不了的叶子一律判为非法（供持久化拒绝脏数据）", () => {
    expect(leafKindOf("nope")).toBeNull();
    expect(leafKindOf("editor:")).toBeNull();
    expect(leafKindOf("plugin:")).toBeNull();
    expect(leafKindOf("plugin:only-plugin")).toBeNull();
    expect(leafKindOf("plugin:demo::")).toBeNull();
  });
});

describe("withoutPluginLeaves", () => {
  it("摘掉所有插件叶子，其余结构原样保留", () => {
    const root = row(
      0.5,
      row(0.5, file, makeWorkspaceLeaf(pluginLeafId("demo", "main"))),
      conversation,
    );
    expect(withoutPluginLeaves(root)).toEqual(row(0.5, file, conversation));
  });

  it("没有插件叶子时原样返回", () => {
    const root = row(0.5, file, conversation);
    expect(withoutPluginLeaves(root)).toBe(root);
  });
});

describe("默认布局", () => {
  it("按文件 / 编辑器 / 终端 / 对话的视觉顺序含全部四类", () => {
    expect(collectLeafIds(defaultWorkspaceLayout("pane-root"))).toEqual([
      "file",
      editorLeafId("pane-root"),
      "terminal",
      "conversation",
    ]);
  });
});

describe("removeLeaf / projectVisibleLayout", () => {
  it("摘掉一块后其父分支坍缩为兄弟子树", () => {
    const root = row(0.2, file, row(0.5, conversation, editor));
    expect(removeLeaf(root, "file")).toEqual(row(0.5, conversation, editor));
  });

  it("只剩一块时不再摘除", () => {
    expect(removeLeaf(file, "file")).toEqual(file);
  });

  it("剪枝只保留可见块，全部隐藏时返回 null", () => {
    const root = row(0.2, file, column(0.5, conversation, editor));
    expect(projectVisibleLayout(root, (id) => id === "conversation")).toEqual(conversation);
    expect(projectVisibleLayout(root, () => false)).toBeNull();
  });

  it("渲染树的分支带着它在存储树中的路径", () => {
    const root = row(0.2, file, column(0.5, conversation, editor));
    // 隐藏对话区后，渲染树只剩一层，但该分支对应的是存储树的根。
    expect(projectVisibleLayout(root, (id) => id !== "conversation")).toEqual({
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.2,
      path: [],
      children: [file, editor],
    });
  });

  it("剪枝不改动原树：重新显示时回到原位置", () => {
    const root = row(0.2, file, column(0.5, conversation, editor));
    projectVisibleLayout(root, (id) => id === "file");
    expect(collectLeafIds(root)).toEqual(["file", "conversation", editorLeafId("pane-a")]);
  });
});

describe("moveLeaf", () => {
  it("拖到某块下方：生成上下分栏，源块在下", () => {
    const root = row(0.2, file, row(0.5, conversation, editor));
    const next = moveLeaf(root, editor.leafId, "conversation", WORKSPACE_DROP_EDGE.BOTTOM);
    expect(next).toEqual(row(0.2, file, column(0.5, conversation, editor)));
  });

  it("拖到某块上方：源块落在前侧", () => {
    const root = row(0.5, conversation, editor);
    const next = moveLeaf(root, editor.leafId, "conversation", WORKSPACE_DROP_EDGE.TOP);
    expect(next).toEqual(column(0.5, editor, conversation));
  });

  it("拖到中心：两块互换位置，分支比例不变", () => {
    const root = row(0.2, file, row(0.5, conversation, editor));
    const next = moveLeaf(root, "file", editor.leafId, WORKSPACE_DROP_EDGE.CENTER);
    expect(next).toEqual(row(0.2, editor, row(0.5, conversation, file)));
  });

  it("单个编辑器分屏可以叠到文件树下方，另一个分屏留在原处", () => {
    // 左边文件树，右边横排：对话 + 两个编辑器分屏。
    const root = row(0.2, file, row(0.5, conversation, row(0.5, editor, editorB)));
    const next = moveLeaf(root, editorB.leafId, "file", WORKSPACE_DROP_EDGE.BOTTOM);
    expect(next).toEqual(row(0.2, column(0.5, file, editorB), row(0.5, conversation, editor)));
  });

  it("源与目标相同、或不在树中时原样返回", () => {
    const root = row(0.5, conversation, editor);
    expect(moveLeaf(root, editor.leafId, editor.leafId, WORKSPACE_DROP_EDGE.LEFT)).toEqual(root);
    expect(moveLeaf(root, "file", editor.leafId, WORKSPACE_DROP_EDGE.LEFT)).toEqual(root);
  });

  it("互换后每块仍只出现一次", () => {
    const root = row(0.2, file, column(0.5, conversation, editor));
    const next = swapLeaves(root, "file", "conversation");
    expect(collectLeafIds(next).sort()).toEqual(["conversation", editorLeafId("pane-a"), "file"]);
  });
});

describe("splitLeafSided / collectEditorPaneIds", () => {
  it("在某个编辑器分屏右侧新开一块，视觉顺序随之更新", () => {
    const root = row(0.2, file, row(0.5, conversation, editor));
    const next = splitLeafSided(
      root,
      editor.leafId,
      editorB.leafId,
      WORKSPACE_SPLIT_DIRECTION.COLUMN,
      false,
    );
    expect(collectEditorPaneIds(next)).toEqual(["pane-a", "pane-b"]);
    expect(next).toEqual(row(0.2, file, row(0.5, conversation, column(0.5, editor, editorB))));
  });

  it("newFirst 时新块落在前侧", () => {
    const next = splitLeafSided(
      editor,
      editor.leafId,
      editorB.leafId,
      WORKSPACE_SPLIT_DIRECTION.ROW,
      true,
    );
    expect(collectEditorPaneIds(next)).toEqual(["pane-b", "pane-a"]);
  });
});

describe("setRatioAtPath", () => {
  it("按路径改写指定分支的比例", () => {
    const root = row(0.2, file, row(0.5, conversation, editor));
    expect(setRatioAtPath(root, [1], 0.8)).toEqual(row(0.2, file, row(0.8, conversation, editor)));
  });

  it("路径非法或指向 leaf 时原样返回", () => {
    const root = row(0.2, file, editor);
    expect(setRatioAtPath(root, [0], 0.8)).toEqual(root);
    expect(setRatioAtPath(root, [5], 0.8)).toEqual(root);
  });
});

describe("ensureRequiredLeaves", () => {
  it("缺失的普通工作区补到右侧，终端贴近编辑器", () => {
    const restored = ensureRequiredLeaves(row(0.4, conversation, editor), "pane-root");
    expect(collectLeafIds(restored)).toEqual([
      "conversation",
      editorLeafId("pane-a"),
      "terminal",
      "file",
    ]);
  });

  it("一个编辑器分屏都没有时补一个默认分屏", () => {
    const restored = ensureRequiredLeaves(row(0.4, file, conversation), "pane-root");
    expect(collectEditorPaneIds(restored)).toEqual(["pane-root"]);
  });

  it("已有多个编辑器分屏时不再多补", () => {
    const root = row(0.2, file, row(0.5, conversation, row(0.5, editor, editorB)));
    expect(collectEditorPaneIds(ensureRequiredLeaves(root, "pane-root"))).toEqual([
      "pane-a",
      "pane-b",
    ]);
  });
});

describe("rowLayoutFromWeights", () => {
  it("按像素权重换算成右倾横排树", () => {
    const weights: Record<string, number> = {
      file: 240,
      conversation: 540,
      [editorLeafId("pane-root")]: 520,
    };
    const root = rowLayoutFromWeights(
      ["file", "conversation", editorLeafId("pane-root")],
      (id) => weights[id],
    );
    expect(collectLeafIds(root)).toEqual(["file", "conversation", editorLeafId("pane-root")]);
    expect(root.type === "split" && root.ratio).toBeCloseTo(240 / 1300);
  });
});
