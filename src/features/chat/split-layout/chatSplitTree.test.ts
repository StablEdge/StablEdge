// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { scopedPersistStorage } from "../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../platform/storage";
import { readConversationTabs, writeConversationTabs } from "../../../stores/chatTabsPersistence";
import {
  WORKSPACE_DROP_EDGE,
  makeWorkspaceLeaf,
  type WorkspaceNode,
} from "../../../stores/workspaceLayoutTree";
import { useChatStore } from "../../../stores/chatStore";
import { useChatSplitLayoutStore } from "./chatSplitLayoutStore";
import {
  defaultChatLayout,
  flattenChatLayout,
  insertIndexOf,
  parseChatLayout,
  reconcileChatLayout,
  splitChatLayout,
} from "./chatSplitTree";

const pane = (groupId: string) => ({ kind: "pane", groupId });

function row(...children: WorkspaceNode[]): WorkspaceNode {
  return { type: "split", direction: "row", ratio: 0.5, children: [children[0], children[1]] };
}

describe("chatSplitTree", () => {
  it("没分过上下时就是按 chatGroups 顺序的一排等分", () => {
    expect(flattenChatLayout(defaultChatLayout(["a", "b", "c"]))).toEqual({
      kind: "split",
      direction: "row",
      children: [pane("a"), pane("b"), pane("c")],
    });
    expect(flattenChatLayout(defaultChatLayout(["a"]))).toEqual(pane("a"));
  });

  it.each([
    [WORKSPACE_DROP_EDGE.LEFT, "row", ["n", "b"], ["a", "n", "b"]],
    [WORKSPACE_DROP_EDGE.RIGHT, "row", ["b", "n"], ["a", "b", "n"]],
    [WORKSPACE_DROP_EDGE.TOP, "column", ["n", "b"], ["a", "n", "b"]],
    [WORKSPACE_DROP_EDGE.BOTTOM, "column", ["b", "n"], ["a", "b", "n"]],
  ])("在 b 的 %s 边切出 n：方向 %s、顺序与插入位置", (edge, direction, pair, order) => {
    const tree = splitChatLayout(defaultChatLayout(["a", "b"]), "b", "n", edge);
    const flat = flattenChatLayout(tree);
    if (direction === "row") {
      expect(flat).toEqual({ kind: "split", direction: "row", children: order.map(pane) });
    } else {
      expect(flat).toEqual({
        kind: "split",
        direction: "row",
        children: [pane("a"), { kind: "split", direction, children: pair.map(pane) }],
      });
    }
    expect(insertIndexOf(tree, "n", ["a", "b"])).toBe(order.indexOf("n"));
  });

  it("中心落点不分屏", () => {
    const tree = defaultChatLayout(["a", "b"]);
    expect(splitChatLayout(tree, "b", "n", WORKSPACE_DROP_EDGE.CENTER)).toBe(tree);
  });

  it("对齐：摘掉已关的栏（父节点坍缩），新开的栏挂在列表前一栏右侧", () => {
    const tree = splitChatLayout(
      defaultChatLayout(["a", "b"]),
      "b",
      "n",
      WORKSPACE_DROP_EDGE.BOTTOM,
    );
    expect(flattenChatLayout(reconcileChatLayout(tree, ["a", "b"]))).toEqual({
      kind: "split",
      direction: "row",
      children: [pane("a"), pane("b")],
    });
    expect(flattenChatLayout(reconcileChatLayout(tree, ["n"]))).toEqual(pane("n"));
    expect(flattenChatLayout(reconcileChatLayout(makeWorkspaceLeaf("a"), ["x", "a"]))).toEqual({
      kind: "split",
      direction: "row",
      children: [pane("x"), pane("a")],
    });
    expect(reconcileChatLayout(null, ["a", "b"])).toEqual(defaultChatLayout(["a", "b"]));
    expect(reconcileChatLayout(makeWorkspaceLeaf("gone"), ["a"])).toEqual(makeWorkspaceLeaf("a"));
  });

  it("读回：合法树原样、重复 / 非法方向 / 超过栏数上限返回 null", () => {
    const tree = splitChatLayout(defaultChatLayout(["a", "b"]), "a", "n", WORKSPACE_DROP_EDGE.TOP);
    expect(parseChatLayout(JSON.parse(JSON.stringify(tree)))).toEqual(tree);
    expect(parseChatLayout(row(makeWorkspaceLeaf("a"), makeWorkspaceLeaf("a")))).toBeNull();
    expect(
      parseChatLayout({ ...row(makeWorkspaceLeaf("a"), makeWorkspaceLeaf("b")), direction: "x" }),
    ).toBeNull();
    const four = row(
      row(makeWorkspaceLeaf("a"), makeWorkspaceLeaf("b")),
      row(makeWorkspaceLeaf("c"), makeWorkspaceLeaf("d")),
    );
    expect(parseChatLayout(four)).toBeNull();
    expect(parseChatLayout("nope")).toBeNull();
  });
});

describe("布局树持久化", () => {
  beforeEach(() => {
    localStorage.clear();
    scopedPersistStorage.forgetHydration();
    useChatSplitLayoutStore.setState({ tree: null, dropTarget: null });
  });

  const tabs = {
    chatGroups: [
      { id: "a", tabIds: ["t1"], activeId: "t1" },
      { id: "n", tabIds: ["t2"], activeId: "t2" },
      { id: "b", tabIds: ["t3"], activeId: "t3" },
    ],
    focusedChatGroupId: "a",
    openTabIds: ["t1"],
    activeThreadId: "t1",
    _loaded: true,
  };

  it("上下分栏随标签快照往返", async () => {
    expect(await readConversationTabs()).toBeNull();
    const tree = splitChatLayout(defaultChatLayout(["a", "b"]), "b", "n", WORKSPACE_DROP_EDGE.TOP);
    useChatStore.setState({ chatGroups: tabs.chatGroups, focusedChatGroupId: "a" });
    useChatSplitLayoutStore.setState({ tree });
    writeConversationTabs(tabs);
    useChatSplitLayoutStore.setState({ tree: null });
    await readConversationTabs();
    expect(useChatSplitLayoutStore.getState().tree).toEqual(tree);
  });

  it("没有分过上下时快照不带 layout，旧快照读入时布局为空", async () => {
    expect(await readConversationTabs()).toBeNull();
    writeConversationTabs(tabs);
    const stored = JSON.parse(
      localStorage.getItem(STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1) ?? "{}",
    ) as Record<string, unknown>;
    expect(stored).not.toHaveProperty("layout");
    await readConversationTabs();
    expect(useChatSplitLayoutStore.getState().tree).toBeNull();
  });
});
