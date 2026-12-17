/**
 * 布局树与像素的换算层（无 React / IO 依赖，可单测）。
 *
 * 树本身只谈比例——比例与容器尺寸无关，同一棵树在窗口化 / 最大化 / 竖排下都成立。
 * 但有两处非谈像素不可：拖动分隔条时要把光标位置换算成比例，以及要保证任何一块都
 * 不会被拖到不可用的尺寸。这两件事都要知道「每块内容最少需要多大」，于是单独收在
 * 这里，把纯拓扑的 `workspaceLayoutTree` 与屏幕尺寸隔开。
 */
import {
  WORKSPACE_SPLIT_DEFAULT_RATIO,
  WORKSPACE_SPLIT_DIRECTION,
  clampWorkspaceRatio,
  type WorkspaceLeafId,
  type WorkspaceNode,
  type WorkspaceRenderNode,
} from "./workspaceLayoutTree";

/** 只要求「能判方向与孩子」的最小形状，让存储树与渲染树共用同一套测量。 */
export type WorkspaceMeasurableNode = WorkspaceNode | WorkspaceRenderNode;

/** 单块内容在两个方向上的最小可用尺寸（px）。 */
export interface PaneMinSize {
  width: number;
  height: number;
}

/**
 * 递归求子树的最小宽高：row 分支宽度相加、高度取大者，column 分支反之。
 *
 * 既用于按最小尺寸夹取拖拽比例，也用于推导主窗口的最小宽高。
 */
export function measureMinSize(
  node: WorkspaceMeasurableNode,
  minSizeOf: (leafId: WorkspaceLeafId) => PaneMinSize,
): PaneMinSize {
  if (node.type === "leaf") return minSizeOf(node.leafId);
  const first = measureMinSize(node.children[0], minSizeOf);
  const second = measureMinSize(node.children[1], minSizeOf);
  if (node.direction === WORKSPACE_SPLIT_DIRECTION.ROW) {
    return {
      width: first.width + second.width,
      height: Math.max(first.height, second.height),
    };
  }
  return {
    width: Math.max(first.width, second.width),
    height: first.height + second.height,
  };
}

/**
 * 按两侧最小尺寸夹取分割比例，保证任一侧都不会被拖到不可用。
 *
 * 容器本身就装不下两侧最小尺寸时（窗口被压得极窄），下限会越过上限，此时退回对半，
 * 让两侧同等程度地溢出，而不是把某一侧彻底挤没。
 */
export function clampRatioToMinSizes(
  ratio: number,
  containerPx: number,
  firstMinPx: number,
  secondMinPx: number,
): number {
  const bounded = clampWorkspaceRatio(ratio);
  if (containerPx <= 0) return bounded;
  const min = firstMinPx / containerPx;
  const max = 1 - secondMinPx / containerPx;
  if (min > max) return WORKSPACE_SPLIT_DEFAULT_RATIO;
  return Math.min(max, Math.max(min, bounded));
}
