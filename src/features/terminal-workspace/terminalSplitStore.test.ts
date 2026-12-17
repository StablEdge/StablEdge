import { beforeEach, describe, expect, it } from "vitest";
import { WORKSPACE_DROP_EDGE } from "../../stores/workspaceLayoutTree";
import { resetTerminalSplit, useTerminalSplitStore } from "./terminalSplitStore";
import { TERMINAL_ROOT_GROUP_ID, groupIdsOf, setRatioAt } from "./terminalSplitTree";

const store = () => useTerminalSplitStore.getState();

describe("terminalSplitStore", () => {
  beforeEach(() => {
    resetTerminalSplit();
    store().sync(["a", "b", "c"]);
  });

  it("puts new sessions into the focused block and drops gone ones", () => {
    expect(store().groups[TERMINAL_ROOT_GROUP_ID]).toEqual({
      shellIds: ["a", "b", "c"],
      activeId: "a",
    });
    store().sync(["b", "c", "d"]);
    expect(store().groups[TERMINAL_ROOT_GROUP_ID]).toEqual({
      shellIds: ["b", "c", "d"],
      activeId: "b",
    });
  });

  it("splits a session out to the edge it was dropped on", () => {
    store().splitWithShell("b", TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.RIGHT);
    const { tree, groups, focusedGroupId } = store();
    expect(tree.kind).toBe("split");
    if (tree.kind !== "split") return;
    expect(tree.direction).toBe("row");
    expect(tree.first).toEqual({ kind: "group", id: TERMINAL_ROOT_GROUP_ID });
    expect(groups[TERMINAL_ROOT_GROUP_ID].shellIds).toEqual(["a", "c"]);
    expect(groups[focusedGroupId]).toEqual({ shellIds: ["b"], activeId: "b" });

    store().splitWithShell("c", focusedGroupId, WORKSPACE_DROP_EDGE.TOP);
    expect(groupIdsOf(store().tree)).toHaveLength(3);
  });

  it("does not split a block off its only session", () => {
    store().sync(["a"]);
    store().splitWithShell("a", TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.LEFT);
    expect(store().tree).toEqual({ kind: "group", id: TERMINAL_ROOT_GROUP_ID });
  });

  it("collapses a block once its last session moves away or exits", () => {
    store().splitWithShell("b", TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.BOTTOM);
    const other = store().focusedGroupId;
    store().moveShell("b", TERMINAL_ROOT_GROUP_ID, "a", "after");
    expect(store().tree).toEqual({ kind: "group", id: TERMINAL_ROOT_GROUP_ID });
    expect(store().groups[other]).toBeUndefined();
    expect(store().groups[TERMINAL_ROOT_GROUP_ID].shellIds).toEqual(["a", "b", "c"]);

    store().splitWithShell("c", TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.RIGHT);
    store().sync(["a", "b"]);
    expect(store().tree).toEqual({ kind: "group", id: TERMINAL_ROOT_GROUP_ID });
    expect(store().focusedGroupId).toBe(TERMINAL_ROOT_GROUP_ID);
  });

  it("merges a block into its neighbour without losing sessions", () => {
    store().splitWithShell("c", TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.LEFT);
    store().mergeGroup(store().focusedGroupId);
    expect(store().tree).toEqual({ kind: "group", id: TERMINAL_ROOT_GROUP_ID });
    expect(store().groups[TERMINAL_ROOT_GROUP_ID]).toEqual({
      shellIds: ["a", "b", "c"],
      activeId: "c",
    });
  });

  it("moves into the block instead of splitting past four blocks", () => {
    store().sync(["a", "b", "c", "d", "e"]);
    for (const id of ["b", "c", "d"]) {
      store().splitWithShell(id, TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.RIGHT);
    }
    expect(groupIdsOf(store().tree)).toHaveLength(4);
    store().splitWithShell("e", TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.RIGHT);
    expect(groupIdsOf(store().tree)).toHaveLength(4);
    expect(store().groups[TERMINAL_ROOT_GROUP_ID].shellIds).toEqual(["a", "e"]);
  });

  it("reveals a session in whichever block holds it", () => {
    store().splitWithShell("b", TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.RIGHT);
    store().focusGroup(TERMINAL_ROOT_GROUP_ID);
    store().reveal("b");
    expect(store().groups[store().focusedGroupId].activeId).toBe("b");
    expect(store().focusedGroupId).not.toBe(TERMINAL_ROOT_GROUP_ID);
  });

  it("clamps split ratios", () => {
    store().splitWithShell("b", TERMINAL_ROOT_GROUP_ID, WORKSPACE_DROP_EDGE.RIGHT);
    const tree = setRatioAt(store().tree, [], 0.99);
    expect(tree.kind === "split" && tree.ratio).toBe(0.85);
  });
});
