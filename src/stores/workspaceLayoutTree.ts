/**
 * 对话工作区布局树的纯数据模型与算法（无 React / IO 依赖，可单测）。
 *
 * 整个工作区是**一棵**二叉布局树：leaf 是一块可见内容，branch 记录方向（row = 左右 /
 * column = 上下）与第一个子节点的占比 `ratio`，任意嵌套。因此三类工作区既能横排、
 * 竖排，也能摆成「左边文件树，右边上下叠对话与编辑器」这类结构。
 *
 * 关键点：编辑器的**每个分屏组各自是一个 leaf**，而不是「编辑工作区」整体占一个 leaf。
 * 这样一个终端分屏可以单独摆到文件树下方，另一个代码分屏留在右边——编辑器内部不再
 * 有第二棵分屏树，拆分/关闭分屏就是在这棵树上加/减 leaf。插件工作区同理，一个插件
 * 工作区就是一块 leaf，可以多个并存（见 `PLUGIN_LEAF_PREFIX`）。
 *
 * 尺寸用**比例**而非像素：比例与容器宽高无关，同一棵树在窗口化 / 最大化 / 竖排下都
 * 成立。与像素有关的换算（各块最小宽高、拖拽夹取）全在 `workspaceLayoutMetrics`。
 */

import {
  WORKSPACE_PANE_KIND,
  editorLeafId,
  editorPaneIdOf,
  pluginLeafRefOf,
  type WorkspaceLeafId,
} from "./workspaceLeafIds";

export {
  EDITOR_LEAF_PREFIX,
  PLUGIN_LEAF_PREFIX,
  WORKSPACE_PANE_KIND_ORDER,
  createEditorPaneId,
  isResidentPaneKind,
  leafKindOf,
  pluginLeafId,
} from "./workspaceLeafIds";
export type {
  PluginLeafRef,
  WorkspacePaneKind,
  WorkspaceResidentPaneKind,
} from "./workspaceLeafIds";
export { WORKSPACE_PANE_KIND, editorLeafId, editorPaneIdOf, pluginLeafRefOf };
export type { WorkspaceLeafId };

export const WORKSPACE_SPLIT_DIRECTION = {
  ROW: "row",
  COLUMN: "column",
} as const;

export type WorkspaceSplitDirection =
  (typeof WORKSPACE_SPLIT_DIRECTION)[keyof typeof WORKSPACE_SPLIT_DIRECTION];

/** 拖拽落点：四边表示在该侧新开一块，中心表示与目标块互换位置。 */
export const WORKSPACE_DROP_EDGE = {
  LEFT: "left",
  RIGHT: "right",
  TOP: "top",
  BOTTOM: "bottom",
  CENTER: "center",
} as const;

export type WorkspaceDropEdge = (typeof WORKSPACE_DROP_EDGE)[keyof typeof WORKSPACE_DROP_EDGE];

/**
 * 判定落点边时四边各自的感应带占比。
 *
 * 整块工作区的磁贴很大，带宽给到 0.3 才好点中；编辑器内部拖标签时目标更小、中心区
 * 需要留得更宽（中心 = 只把标签挪过去、不分屏），所以用更窄的 `TAB_DROP_EDGE_BAND`。
 */
export const WORKSPACE_DROP_EDGE_BAND = 0.3;
export const TAB_DROP_EDGE_BAND = 0.25;

/** 分割比例的兜底上下限；容器尺寸已知时再按最小宽高进一步收紧。 */
export const WORKSPACE_SPLIT_MIN_RATIO = 0.05;
export const WORKSPACE_SPLIT_MAX_RATIO = 0.95;
export const WORKSPACE_SPLIT_DEFAULT_RATIO = 0.5;

export interface WorkspaceLeaf {
  type: "leaf";
  leafId: WorkspaceLeafId;
}

export interface WorkspaceBranch {
  type: "split";
  direction: WorkspaceSplitDirection;
  /** 第一个子节点（左 / 上）占比。 */
  ratio: number;
  children: [WorkspaceNode, WorkspaceNode];
}

export type WorkspaceNode = WorkspaceLeaf | WorkspaceBranch;

/**
 * 渲染树的分支：结构同 `WorkspaceBranch`，额外带上它在**存储树**中的路径。
 *
 * 隐藏某类工作区会让渲染树比存储树少若干层，两者的路径对不上。把路径在剪枝时就贴到
 * 节点上，拖动分隔条时便能直接改回存储树的对应分支，不必反向猜测两棵树的对应关系。
 */
export interface WorkspaceRenderBranch {
  type: "split";
  direction: WorkspaceSplitDirection;
  ratio: number;
  path: readonly number[];
  children: [WorkspaceRenderNode, WorkspaceRenderNode];
}

export type WorkspaceRenderNode = WorkspaceLeaf | WorkspaceRenderBranch;

export function isWorkspaceLeaf(node: WorkspaceNode): node is WorkspaceLeaf {
  return node.type === "leaf";
}

export function makeWorkspaceLeaf(leafId: WorkspaceLeafId): WorkspaceLeaf {
  return { type: "leaf", leafId };
}

export function clampWorkspaceRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return WORKSPACE_SPLIT_DEFAULT_RATIO;
  return Math.min(WORKSPACE_SPLIT_MAX_RATIO, Math.max(WORKSPACE_SPLIT_MIN_RATIO, ratio));
}

/** 按 DFS 顺序收集所有 leaf id（即从左/上到右/下的视觉顺序）。 */
export function collectLeafIds(node: WorkspaceNode): WorkspaceLeafId[] {
  if (isWorkspaceLeaf(node)) return [node.leafId];
  return [...collectLeafIds(node.children[0]), ...collectLeafIds(node.children[1])];
}

/** 按视觉顺序收集所有插件 leaf id。 */
export function collectPluginLeafIds(node: WorkspaceNode): WorkspaceLeafId[] {
  return collectLeafIds(node).filter((leafId) => pluginLeafRefOf(leafId) !== null);
}

/**
 * 摘掉树上所有插件 leaf。
 *
 * 用于「这批插件整体不该再在场」的时刻——典型是登出：会话连同它背后的凭据一起作废，
 * 留着格子只会在下一个用户进来时显示上一个人开过什么。
 */
export function withoutPluginLeaves(root: WorkspaceNode): WorkspaceNode {
  return collectPluginLeafIds(root).reduce<WorkspaceNode>(
    (node, leafId) => removeLeaf(node, leafId),
    root,
  );
}

/** 按视觉顺序收集所有编辑器分屏组 id。 */
export function collectEditorPaneIds(node: WorkspaceNode): string[] {
  const out: string[] = [];
  for (const leafId of collectLeafIds(node)) {
    const paneId = editorPaneIdOf(leafId);
    if (paneId) out.push(paneId);
  }
  return out;
}

export function hasLeaf(node: WorkspaceNode, leafId: WorkspaceLeafId): boolean {
  return collectLeafIds(node).includes(leafId);
}

/**
 * 默认布局：与官方「办公」预设同一棵树（左文件，中编辑器/终端，右对话）。
 *
 * 新用户默认只看到对话区；其余板块仍保留在树里，
 * 顶部栏或布局编辑页随时可以打开。显隐缺省见 `FRESH_INSTALL_WORKSPACE_LAYOUT_ID`。
 */
export function defaultWorkspaceLayout(defaultEditorPaneId: string): WorkspaceNode {
  return {
    type: "split",
    direction: WORKSPACE_SPLIT_DIRECTION.ROW,
    ratio: 0.16,
    children: [
      makeWorkspaceLeaf(WORKSPACE_PANE_KIND.FILE),
      {
        type: "split",
        direction: WORKSPACE_SPLIT_DIRECTION.ROW,
        ratio: 0.56,
        children: [
          {
            type: "split",
            direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
            ratio: 0.72,
            children: [
              makeWorkspaceLeaf(editorLeafId(defaultEditorPaneId)),
              makeWorkspaceLeaf(WORKSPACE_PANE_KIND.TERMINAL),
            ],
          },
          makeWorkspaceLeaf(WORKSPACE_PANE_KIND.CONVERSATION),
        ],
      },
    ],
  };
}

/**
 * 按左到右的顺序与各块权重拼一棵右倾的横排树（用于从旧版「顺序 + 像素宽」迁移）。
 *
 * 权重即旧版像素宽；每个 branch 的 ratio = 首项权重 / 其后所有项权重之和。
 */
export function rowLayoutFromWeights(
  order: readonly WorkspaceLeafId[],
  weightOf: (leafId: WorkspaceLeafId) => number,
): WorkspaceNode {
  const [head, ...rest] = order;
  if (head === undefined) return makeWorkspaceLeaf(WORKSPACE_PANE_KIND.CONVERSATION);
  if (rest.length === 0) return makeWorkspaceLeaf(head);
  const headWeight = Math.max(1, weightOf(head));
  const restWeight = rest.reduce((sum, id) => sum + Math.max(1, weightOf(id)), 0);
  return {
    type: "split",
    direction: WORKSPACE_SPLIT_DIRECTION.ROW,
    ratio: clampWorkspaceRatio(headWeight / (headWeight + restWeight)),
    children: [makeWorkspaceLeaf(head), rowLayoutFromWeights(rest, weightOf)],
  };
}

/**
 * 摘掉一个 leaf：其父 branch 坍缩为兄弟子树。树里只剩这一个 leaf 时原样返回
 * （调用方保证不会摘掉最后一块）。
 */
export function removeLeaf(root: WorkspaceNode, leafId: WorkspaceLeafId): WorkspaceNode {
  if (isWorkspaceLeaf(root)) return root;
  const [a, b] = root.children;
  if (isWorkspaceLeaf(a) && a.leafId === leafId) return b;
  if (isWorkspaceLeaf(b) && b.leafId === leafId) return a;
  return { ...root, children: [removeLeaf(a, leafId), removeLeaf(b, leafId)] };
}

/**
 * 把「存下来的完整树」投影成「当前可见的渲染树」：只保留 `keep` 中的 leaf，被摘掉后
 * 只剩一个孩子的 branch 坍缩，全部摘光返回 null。
 *
 * 存储树不受影响，所以隐藏再显示某类工作区，它会回到原来的位置。保留下来的分支都带着
 * 自己在存储树中的 `path`，供拖动分隔条时回写比例。
 */
export function projectVisibleLayout(
  root: WorkspaceNode,
  keep: (leafId: WorkspaceLeafId) => boolean,
  path: readonly number[] = [],
): WorkspaceRenderNode | null {
  if (isWorkspaceLeaf(root)) return keep(root.leafId) ? root : null;
  const first = projectVisibleLayout(root.children[0], keep, [...path, 0]);
  const second = projectVisibleLayout(root.children[1], keep, [...path, 1]);
  if (first && second) {
    return {
      type: "split",
      direction: root.direction,
      ratio: root.ratio,
      path,
      children: [first, second],
    };
  }
  return first ?? second;
}

/** 落点边 → 分割方向 + 新块是否落在前侧（左 / 上）。中心返回 null（不分割）。 */
export function dropEdgeToSplit(
  edge: WorkspaceDropEdge,
): { direction: WorkspaceSplitDirection; newFirst: boolean } | null {
  switch (edge) {
    case WORKSPACE_DROP_EDGE.LEFT:
      return { direction: WORKSPACE_SPLIT_DIRECTION.ROW, newFirst: true };
    case WORKSPACE_DROP_EDGE.RIGHT:
      return { direction: WORKSPACE_SPLIT_DIRECTION.ROW, newFirst: false };
    case WORKSPACE_DROP_EDGE.TOP:
      return { direction: WORKSPACE_SPLIT_DIRECTION.COLUMN, newFirst: true };
    case WORKSPACE_DROP_EDGE.BOTTOM:
      return { direction: WORKSPACE_SPLIT_DIRECTION.COLUMN, newFirst: false };
    default:
      return null;
  }
}

/**
 * 由光标在某块内的归一化坐标（fx / fy ∈ [0,1]）判定落点边：四边感应带内取「相对
 * 带内更深」的一边，都不靠近则为中心。
 */
export function resolveWorkspaceDropEdge(
  fx: number,
  fy: number,
  band: number = WORKSPACE_DROP_EDGE_BAND,
): WorkspaceDropEdge {
  const dl = fx;
  const dr = 1 - fx;
  const dt = fy;
  const db = 1 - fy;
  const min = Math.min(dl, dr, dt, db);
  if (min > band) return WORKSPACE_DROP_EDGE.CENTER;
  if (min === dl) return WORKSPACE_DROP_EDGE.LEFT;
  if (min === dr) return WORKSPACE_DROP_EDGE.RIGHT;
  if (min === dt) return WORKSPACE_DROP_EDGE.TOP;
  return WORKSPACE_DROP_EDGE.BOTTOM;
}

/**
 * 把 `targetLeafId` 所在 leaf 换成一个 branch，新 leaf 按 `newFirst` 落在前侧或后侧。
 *
 * 这是「拆分编辑器分屏」与「把某块拖到另一块边上」共用的底层操作。
 */
export function splitLeafSided(
  root: WorkspaceNode,
  targetLeafId: WorkspaceLeafId,
  newLeafId: WorkspaceLeafId,
  direction: WorkspaceSplitDirection,
  newFirst: boolean,
): WorkspaceNode {
  if (isWorkspaceLeaf(root)) {
    if (root.leafId !== targetLeafId) return root;
    const original = makeWorkspaceLeaf(root.leafId);
    const fresh = makeWorkspaceLeaf(newLeafId);
    return {
      type: "split",
      direction,
      ratio: WORKSPACE_SPLIT_DEFAULT_RATIO,
      children: newFirst ? [fresh, original] : [original, fresh],
    };
  }
  return {
    ...root,
    children: [
      splitLeafSided(root.children[0], targetLeafId, newLeafId, direction, newFirst),
      splitLeafSided(root.children[1], targetLeafId, newLeafId, direction, newFirst),
    ],
  };
}

/** 对调两个 leaf 的位置（各自所在 branch 的比例不变）。 */
export function swapLeaves(
  root: WorkspaceNode,
  a: WorkspaceLeafId,
  b: WorkspaceLeafId,
): WorkspaceNode {
  if (isWorkspaceLeaf(root)) {
    if (root.leafId === a) return makeWorkspaceLeaf(b);
    if (root.leafId === b) return makeWorkspaceLeaf(a);
    return root;
  }
  return {
    ...root,
    children: [swapLeaves(root.children[0], a, b), swapLeaves(root.children[1], a, b)],
  };
}

/**
 * 把 `leafId` 挪到 `targetLeafId` 的某一侧；中心落点表示与目标块互换。
 *
 * 先摘再插：摘掉源 leaf 会让它原来的兄弟顶替父节点的位置，因此目标块在剩下的树里
 * 一定还在，插入后新 branch 默认对半分。源 / 目标相同，或树里找不到其中之一时原样返回。
 */
export function moveLeaf(
  root: WorkspaceNode,
  leafId: WorkspaceLeafId,
  targetLeafId: WorkspaceLeafId,
  edge: WorkspaceDropEdge,
): WorkspaceNode {
  if (leafId === targetLeafId) return root;
  if (!hasLeaf(root, leafId) || !hasLeaf(root, targetLeafId)) return root;
  if (edge === WORKSPACE_DROP_EDGE.CENTER) return swapLeaves(root, leafId, targetLeafId);
  const split = dropEdgeToSplit(edge);
  if (!split) return root;
  const detached = removeLeaf(root, leafId);
  return splitLeafSided(detached, targetLeafId, leafId, split.direction, split.newFirst);
}

/**
 * 按路径（自根起的 0/1 子节点索引序列）设置某 branch 的 ratio。路径无效或指向
 * leaf 则原样返回。
 */
export function setRatioAtPath(
  root: WorkspaceNode,
  path: readonly number[],
  ratio: number,
): WorkspaceNode {
  if (path.length === 0) {
    if (isWorkspaceLeaf(root)) return root;
    return { ...root, ratio: clampWorkspaceRatio(ratio) };
  }
  if (isWorkspaceLeaf(root)) return root;
  const [head, ...rest] = path;
  if (head !== 0 && head !== 1) return root;
  const children: [WorkspaceNode, WorkspaceNode] = [root.children[0], root.children[1]];
  children[head] = setRatioAtPath(root.children[head], rest, ratio);
  return { ...root, children };
}

/**
 * 补齐树里缺失的必备 leaf：文件区、对话区、终端各一块，以及至少一个编辑器分屏组。
 *
 * 存量快照来自旧版本、或用户把编辑器分屏全关光时走这条路：已有排布照旧，缺的在右侧
 * 补一块，而不是把用户辛苦排的版整个重置。
 */
export function ensureRequiredLeaves(
  root: WorkspaceNode,
  defaultEditorPaneId: string,
): WorkspaceNode {
  const present = new Set(collectLeafIds(root));
  const missing: WorkspaceLeafId[] = [];
  if (!present.has(WORKSPACE_PANE_KIND.FILE)) missing.push(WORKSPACE_PANE_KIND.FILE);
  if (!present.has(WORKSPACE_PANE_KIND.CONVERSATION)) {
    missing.push(WORKSPACE_PANE_KIND.CONVERSATION);
  }
  if (collectEditorPaneIds(root).length === 0) missing.push(editorLeafId(defaultEditorPaneId));

  let next = root;
  for (const leafId of missing) {
    next = {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: WORKSPACE_SPLIT_DEFAULT_RATIO,
      children: [next, makeWorkspaceLeaf(leafId)],
    };
  }
  if (!present.has(WORKSPACE_PANE_KIND.TERMINAL)) {
    const editorPaneId = collectEditorPaneIds(next)[0] ?? defaultEditorPaneId;
    next = splitLeafSided(
      next,
      editorLeafId(editorPaneId),
      WORKSPACE_PANE_KIND.TERMINAL,
      WORKSPACE_SPLIT_DIRECTION.COLUMN,
      false,
    );
  }
  return next;
}
