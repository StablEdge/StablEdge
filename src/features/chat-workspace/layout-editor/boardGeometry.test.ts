import { describe, expect, it } from "vitest";
import {
  WORKSPACE_SPLIT_DIRECTION,
  makeWorkspaceLeaf,
  type WorkspaceRenderBranch,
} from "../../../stores/workspaceLayoutTree";
import { CHAT_PANE_MIN_SIZE } from "../chatPaneLayout";
import { CONVERSATION_MIN_WIDTH } from "../project-files/constants";
import {
  IDENTITY_SCALE,
  boardScale,
  clampBranchRatio,
  dropWouldOverflow,
  peekMustOverlay,
  resolveBranchGeometry,
} from "./boardGeometry";

function rowBranch(ratio: number): WorkspaceRenderBranch {
  return {
    type: "split",
    direction: WORKSPACE_SPLIT_DIRECTION.ROW,
    ratio,
    path: [],
    children: [makeWorkspaceLeaf("file"), makeWorkspaceLeaf("conversation")],
  };
}

describe("boardGeometry", () => {
  it("画布尺寸未知时按 1:1 换算", () => {
    expect(boardScale({ width: 1000, height: 800 }, { width: 0, height: 0 })).toBe(IDENTITY_SCALE);
    expect(boardScale({ width: 1000, height: 800 }, { width: 500, height: 400 })).toEqual({
      x: 2,
      y: 2,
    });
  });

  it("按真实像素夹取：对话区不会被拖到最小宽度以下", () => {
    const branch = rowBranch(0.5);
    // 画布 500px、真实 1000px：对话至少 540 真实 px → 文件区最多 46%。
    const ratio = clampBranchRatio(branch, 0.9, 500, { x: 2, y: 2 });
    expect(ratio).toBeCloseTo(1 - CONVERSATION_MIN_WIDTH / 1000);
    const min = clampBranchRatio(branch, 0.01, 500, { x: 2, y: 2 });
    expect(min).toBeCloseTo(CHAT_PANE_MIN_SIZE.file.width / 1000);
  });

  it("分支几何按夹取后的比例分配，扣掉分隔条", () => {
    const geometry = resolveBranchGeometry(
      rowBranch(0.9),
      { width: 508, height: 300 },
      {
        x: 2,
        y: 2,
      },
      8,
    );
    expect(geometry.ratio).toBeLessThan(0.9);
    expect(geometry.first.width + geometry.second.width).toBeCloseTo(500);
    expect(geometry.first.height).toBe(300);
  });

  it("只拦让布局变得更放不下的落点", () => {
    const narrow = { width: 600, height: 2000 };
    const single = makeWorkspaceLeaf("conversation");
    expect(dropWouldOverflow(single, rowBranch(0.5), narrow)).toBe(true);
    expect(dropWouldOverflow(single, rowBranch(0.5), { width: 2000, height: 2000 })).toBe(false);
    // 当前已经超出时，往回挪（不更宽）不拦。
    expect(dropWouldOverflow(rowBranch(0.5), rowBranch(0.3), narrow)).toBe(false);
  });

  it("对话剩余宽度不足时临时编辑器改为浮层", () => {
    expect(peekMustOverlay(500, 2, 0.46)).toBe(false);
    expect(peekMustOverlay(400, 2, 0.46)).toBe(true);
    expect(peekMustOverlay(0, 2, 0.46)).toBe(false);
  });
});
