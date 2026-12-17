import { describe, expect, it } from "vitest";
import {
  WORKSPACE_PANE_KIND,
  WORKSPACE_SPLIT_DIRECTION,
  editorLeafId,
  makeWorkspaceLeaf,
  type WorkspaceNode,
} from "../../../stores/workspaceLayoutTree";
import { findRightEditorPaneId } from "./rightEditorPane";

const RATIO = 0.5;
const leaf = (paneId: string) => makeWorkspaceLeaf(editorLeafId(paneId));
const split = (
  direction: (typeof WORKSPACE_SPLIT_DIRECTION)[keyof typeof WORKSPACE_SPLIT_DIRECTION],
  first: WorkspaceNode,
  second: WorkspaceNode,
): WorkspaceNode => ({ type: "split", direction, ratio: RATIO, children: [first, second] });
const row = (a: WorkspaceNode, b: WorkspaceNode) => split(WORKSPACE_SPLIT_DIRECTION.ROW, a, b);
const column = (a: WorkspaceNode, b: WorkspaceNode) =>
  split(WORKSPACE_SPLIT_DIRECTION.COLUMN, a, b);

describe("findRightEditorPaneId", () => {
  it("横排右半边的编辑分屏组算右边；它自己在右半边时不算", () => {
    const root = row(leaf("a"), leaf("b"));
    expect(findRightEditorPaneId(root, "a")).toBe("b");
    expect(findRightEditorPaneId(root, "b")).toBeNull();
  });

  it("竖排（上下）不算右边", () => {
    expect(findRightEditorPaneId(column(leaf("a"), leaf("b")), "a")).toBeNull();
  });

  it("右边只有对话区时继续往上找；都没有返回 null", () => {
    const conversation = makeWorkspaceLeaf(WORKSPACE_PANE_KIND.CONVERSATION);
    expect(findRightEditorPaneId(row(leaf("a"), conversation), "a")).toBeNull();
    const nested = row(row(leaf("a"), conversation), column(leaf("b"), leaf("c")));
    expect(findRightEditorPaneId(nested, "a")).toBe("b");
  });

  it("取离得最近的那一侧", () => {
    const root = row(row(leaf("a"), leaf("near")), leaf("far"));
    expect(findRightEditorPaneId(root, "a")).toBe("near");
  });

  it("分屏组不在树上返回 null", () => {
    expect(findRightEditorPaneId(leaf("a"), "missing")).toBeNull();
  });
});
