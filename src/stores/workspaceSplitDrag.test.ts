import { describe, expect, it } from "vitest";
import { clampRatioToMinSizes } from "./workspaceLayoutMetrics";
import {
  WORKSPACE_SPLIT_DIRECTION,
  editorLeafId,
  type WorkspaceLeafId,
  type WorkspaceRenderBranch,
  type WorkspaceRenderNode,
} from "./workspaceLayoutTree";
import { planSplitDrag, type SplitDragContext } from "./workspaceSplitDrag";

const ROW = WORKSPACE_SPLIT_DIRECTION.ROW;
const EDITOR = editorLeafId("pane-a");
const TOTAL = 1600;

/** 与 `CHAT_PANE_MIN_SIZE` 同档的最小宽度（高度与横排无关）。 */
const MIN_WIDTH: Record<string, number> = { file: 160, conversation: 540, terminal: 240 };
const minWidthOf = (leafId: WorkspaceLeafId) => MIN_WIDTH[leafId] ?? 320;

const leaf = (leafId: WorkspaceLeafId): WorkspaceRenderNode => ({ type: "leaf", leafId });

function branch(
  ratio: number,
  path: number[],
  first: WorkspaceRenderNode,
  second: WorkspaceRenderNode,
): WorkspaceRenderBranch {
  return { type: "split", direction: ROW, ratio, path, children: [first, second] };
}

function ctxWith(hidden: WorkspaceLeafId[] = []): SplitDragContext {
  const isVisible = (leafId: WorkspaceLeafId) => !hidden.includes(leafId);
  return {
    isVisible,
    minSizeOf: (leafId) => ({ width: isVisible(leafId) ? minWidthOf(leafId) : 0, height: 0 }),
  };
}

/** 文件 320 | 对话 640 | 编辑器 640（最小宽 160 / 540 / 320）。 */
function threeColumns() {
  const inner = branch(0.5, [1], leaf("conversation"), leaf(EDITOR));
  return { root: branch(0.2, [], leaf("file"), inner), inner };
}

/** 按根比例与内层比例还原三栏像素宽。 */
function widths(rootRatio: number, innerRatio: number) {
  const left = rootRatio * TOTAL;
  const rest = TOTAL - left;
  return { left, center: innerRatio * rest, right: (1 - innerRatio) * rest };
}

describe("planSplitDrag 拖左侧分隔条", () => {
  it("只改左栏与中栏，右栏像素不变", () => {
    const { root } = threeColumns();
    const plan = planSplitDrag(root, TOTAL, 400 / TOTAL, ctxWith());

    expect(plan.ratio).toBeCloseTo(0.25);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].path).toEqual([1]);
    const w = widths(plan.ratio, plan.updates[0].ratio);
    expect(w.left).toBeCloseTo(400);
    expect(w.center).toBeCloseTo(560);
    expect(w.right).toBeCloseTo(640);
  });

  it("中栏到最小宽度时被截住，不去挤右栏", () => {
    const { root } = threeColumns();
    const plan = planSplitDrag(root, TOTAL, 0.6, ctxWith());

    const w = widths(plan.ratio, plan.updates[0].ratio);
    expect(w.center).toBeCloseTo(540);
    expect(w.right).toBeCloseTo(640);
    expect(w.left).toBeCloseTo(TOTAL - 540 - 640);
  });

  it("左栏到最小宽度时被截住，右栏仍不变", () => {
    const { root } = threeColumns();
    const plan = planSplitDrag(root, TOTAL, 0.01, ctxWith());

    const w = widths(plan.ratio, plan.updates[0].ratio);
    expect(w.left).toBeCloseTo(160);
    expect(w.right).toBeCloseTo(640);
  });

  it("中间夹着被隐藏的块时穿过去补偿真正贴边的分支", () => {
    const nested = branch(0.5, [1, 0], leaf("terminal"), leaf("conversation"));
    const root = branch(0.2, [], leaf("file"), branch(0.5, [1], nested, leaf(EDITOR)));
    const plan = planSplitDrag(root, TOTAL, 400 / TOTAL, ctxWith(["terminal"]));

    expect(plan.updates.map((u) => u.path)).toEqual([[1]]);
    expect(widths(plan.ratio, plan.updates[0].ratio).right).toBeCloseTo(640);
  });
});

describe("planSplitDrag 拖右侧分隔条", () => {
  it("保持原行为：只按两侧最小宽度夹取，不连带改写别的分支", () => {
    const { inner } = threeColumns();
    const innerPx = TOTAL * 0.8;
    for (const raw of [0.3, 0.5, 0.7, 0.9]) {
      const plan = planSplitDrag(inner, innerPx, raw, ctxWith());
      expect(plan.updates).toEqual([]);
      expect(plan.ratio).toBe(clampRatioToMinSizes(raw, innerPx, 540, 320));
    }
  });

  it("左倾树 (文件 | 对话) | 编辑器：拖右侧分隔条时左栏像素不变", () => {
    const left = branch(0.25, [0], leaf("file"), leaf("conversation"));
    const root = branch(0.75, [], left, leaf(EDITOR));
    const plan = planSplitDrag(root, TOTAL, 0.7, ctxWith());

    expect(plan.ratio).toBeCloseTo(0.7);
    expect(plan.updates[0].path).toEqual([0]);
    // 拖拽前文件栏 = 0.25 × 1200 = 300px。
    expect(plan.updates[0].ratio * plan.ratio * TOTAL).toBeCloseTo(300);
  });
});

describe("planSplitDrag 边界", () => {
  it("容器装不下两侧最小宽度时沿用原规则，不做像素固定", () => {
    const { root } = threeColumns();
    const plan = planSplitDrag(root, 900, 0.3, ctxWith());
    expect(plan).toEqual({ ratio: 0.5, updates: [] });
  });

  it("中栏已顶在下限时，左栏不能再变宽，但仍可以变窄", () => {
    const inner = branch(0.5, [1], leaf("conversation"), leaf(EDITOR));
    // 文件 420 | 对话 540（已到下限）| 编辑器 640。
    const root = branch(420 / TOTAL, [], leaf("file"), { ...inner, ratio: 540 / 1180 });
    const wider = planSplitDrag(root, TOTAL, 0.4, ctxWith());
    expect(wider.ratio).toBeCloseTo(420 / TOTAL);
    const narrower = planSplitDrag(root, TOTAL, 0.2, ctxWith());
    expect(narrower.ratio).toBeCloseTo(0.2);
    expect(widths(narrower.ratio, narrower.updates[0].ratio).right).toBeCloseTo(640);
  });
});
