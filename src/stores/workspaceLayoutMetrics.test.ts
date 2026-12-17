import { describe, expect, it } from "vitest";
import { clampRatioToMinSizes, measureMinSize } from "./workspaceLayoutMetrics";
import {
  WORKSPACE_SPLIT_DIRECTION,
  editorLeafId,
  makeWorkspaceLeaf,
  type WorkspaceLeafId,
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

describe("measureMinSize", () => {
  const minSizeOf = (leafId: WorkspaceLeafId) =>
    leafId === "file"
      ? { width: 100, height: 10 }
      : leafId === "conversation"
        ? { width: 200, height: 20 }
        : { width: 300, height: 30 };

  it("横排累加宽度、取最大高度", () => {
    const root = row(0.5, file, row(0.5, conversation, editor));
    expect(measureMinSize(root, minSizeOf)).toEqual({ width: 600, height: 30 });
  });

  it("竖排累加高度、取最大宽度", () => {
    const root = column(0.5, file, column(0.5, conversation, editor));
    expect(measureMinSize(root, minSizeOf)).toEqual({ width: 300, height: 60 });
  });

  it("混合嵌套按各自方向汇总", () => {
    // 左边文件树，右边上下叠对话与编辑器。
    const root = row(0.3, file, column(0.5, conversation, editor));
    expect(measureMinSize(root, minSizeOf)).toEqual({ width: 400, height: 50 });
  });

  it("多个编辑器分屏各自计入，横排时窗口最小宽随之变宽", () => {
    const one = row(0.5, conversation, editor);
    const two = row(0.5, conversation, row(0.5, editor, editorB));
    expect(measureMinSize(two, minSizeOf).width - measureMinSize(one, minSizeOf).width).toBe(300);
  });
});

describe("clampRatioToMinSizes", () => {
  it("把比例夹在两侧最小尺寸允许的区间内", () => {
    expect(clampRatioToMinSizes(0.01, 1000, 200, 300)).toBeCloseTo(0.2);
    expect(clampRatioToMinSizes(0.99, 1000, 200, 300)).toBeCloseTo(0.7);
    expect(clampRatioToMinSizes(0.5, 1000, 200, 300)).toBeCloseTo(0.5);
  });

  it("容器装不下两侧最小尺寸时退回对半", () => {
    expect(clampRatioToMinSizes(0.9, 300, 200, 300)).toBe(0.5);
  });

  it("容器尺寸未知时只走兜底上下限", () => {
    expect(clampRatioToMinSizes(2, 0, 200, 300)).toBe(0.95);
  });
});
