/**
 * 终端区内部的分屏树：只在终端工作区里切块，不进工作区布局树。
 *
 * 叶子是一块终端组（自带标签栏），分支按 `ratio` 把空间分给两侧。会话 id 只在本次运行
 * 有效，所以整棵树不落库，重启后回到单块。
 */
import {
  WORKSPACE_DROP_EDGE,
  WORKSPACE_SPLIT_DIRECTION,
  type WorkspaceDropEdge,
} from "../../stores/workspaceLayoutTree";

export type TerminalSplitDirection =
  (typeof WORKSPACE_SPLIT_DIRECTION)[keyof typeof WORKSPACE_SPLIT_DIRECTION];

export type TerminalSplitNode =
  | { kind: "group"; id: string }
  | {
      kind: "split";
      direction: TerminalSplitDirection;
      ratio: number;
      first: TerminalSplitNode;
      second: TerminalSplitNode;
    };

/** 从根到某个分支的路径：0 = first，1 = second。 */
export type TerminalSplitPath = readonly (0 | 1)[];

export const TERMINAL_ROOT_GROUP_ID = "main";
export const MAX_TERMINAL_GROUPS = 4;
const DEFAULT_SPLIT_RATIO = 0.5;
export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;

export function groupLeaf(id: string): TerminalSplitNode {
  return { kind: "group", id };
}

export function groupIdsOf(node: TerminalSplitNode): string[] {
  return node.kind === "group"
    ? [node.id]
    : [...groupIdsOf(node.first), ...groupIdsOf(node.second)];
}

/** 在目标块的某条边切出新块；目标不存在或落点为中心时原样返回。 */
export function splitGroupAt(
  node: TerminalSplitNode,
  targetId: string,
  edge: WorkspaceDropEdge,
  newId: string,
): TerminalSplitNode {
  if (edge === WORKSPACE_DROP_EDGE.CENTER) return node;
  if (node.kind === "group") {
    if (node.id !== targetId) return node;
    const direction =
      edge === WORKSPACE_DROP_EDGE.LEFT || edge === WORKSPACE_DROP_EDGE.RIGHT
        ? WORKSPACE_SPLIT_DIRECTION.ROW
        : WORKSPACE_SPLIT_DIRECTION.COLUMN;
    const newFirst = edge === WORKSPACE_DROP_EDGE.LEFT || edge === WORKSPACE_DROP_EDGE.TOP;
    return {
      kind: "split",
      direction,
      ratio: DEFAULT_SPLIT_RATIO,
      first: newFirst ? groupLeaf(newId) : node,
      second: newFirst ? node : groupLeaf(newId),
    };
  }
  const first = splitGroupAt(node.first, targetId, edge, newId);
  const second = splitGroupAt(node.second, targetId, edge, newId);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

/** 摘掉一块，其兄弟顶上父分支的位置；摘掉的是整棵树时返回 null。 */
export function removeGroup(node: TerminalSplitNode, id: string): TerminalSplitNode | null {
  if (node.kind === "group") return node.id === id ? null : node;
  const first = removeGroup(node.first, id);
  const second = removeGroup(node.second, id);
  if (!first) return second;
  if (!second) return first;
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

/** 与该块同一分支另一侧里离它最近的块（合并回去时的去处）。 */
export function siblingGroupOf(node: TerminalSplitNode, id: string): string | null {
  if (node.kind === "group") return null;
  if (node.first.kind === "group" && node.first.id === id) return groupIdsOf(node.second)[0];
  if (node.second.kind === "group" && node.second.id === id) {
    const ids = groupIdsOf(node.first);
    return ids[ids.length - 1];
  }
  return siblingGroupOf(node.first, id) ?? siblingGroupOf(node.second, id);
}

export function clampSplitRatio(ratio: number): number {
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
}

export function setRatioAt(
  node: TerminalSplitNode,
  path: TerminalSplitPath,
  ratio: number,
): TerminalSplitNode {
  if (node.kind === "group") return node;
  if (path.length === 0) {
    const next = clampSplitRatio(ratio);
    return next === node.ratio ? node : { ...node, ratio: next };
  }
  const [head, ...rest] = path;
  if (head === 0) {
    const first = setRatioAt(node.first, rest, ratio);
    return first === node.first ? node : { ...node, first };
  }
  const second = setRatioAt(node.second, rest, ratio);
  return second === node.second ? node : { ...node, second };
}
