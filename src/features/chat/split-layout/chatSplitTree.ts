/**
 * 对话分栏的布局树（纯函数）。
 *
 * 原先对话区只有一条 `chatGroups` 列表、恒为左右并排；四边分屏要能上下叠，所以在列表之外
 * 再记一棵与工作区 / 编辑器分屏同构的二叉布局树（`WorkspaceNode`，leaf = 栏 id），拆分、
 * 摘除、边→方向全部复用 `workspaceLayoutTree` 的现成算法。
 *
 * `chatGroups` 仍是栏的唯一真源（存在与否、标签、聚焦）；树只管摆放，渲染与持久化前都先
 * {@link reconcileChatLayout} 对齐：摘掉已关的栏，补上经别的入口新开的栏（挂在它在列表里的
 * 前一栏右侧，与原先「向右新开一栏」一致）。
 *
 * 对话栏没有拖动分隔条，比例不参与渲染：同方向的嵌套在渲染时摊平成一排等分子块
 * （{@link flattenChatLayout}），三栏横排仍是三等分，与原先一样。
 */
import {
  WORKSPACE_SPLIT_DEFAULT_RATIO,
  WORKSPACE_SPLIT_DIRECTION,
  collectLeafIds,
  dropEdgeToSplit,
  isWorkspaceLeaf,
  makeWorkspaceLeaf,
  removeLeaf,
  rowLayoutFromWeights,
  splitLeafSided,
  type WorkspaceDropEdge,
  type WorkspaceNode,
  type WorkspaceSplitDirection,
} from "../../../stores/workspaceLayoutTree";
import { CHAT_GROUPS_MAX } from "../../../stores/chatActions/chatGroupActions";

const EQUAL_WEIGHT = 1;
const SPLIT_CHILD_COUNT = 2;

export type ChatLayoutRenderNode =
  | { kind: "pane"; groupId: string }
  | { kind: "split"; direction: WorkspaceSplitDirection; children: ChatLayoutRenderNode[] };

export function defaultChatLayout(groupIds: readonly string[]): WorkspaceNode {
  return rowLayoutFromWeights([...groupIds], () => EQUAL_WEIGHT);
}

/** 让树的 leaf 恰好是 `groupIds`：摘掉多余的，缺的挂在列表里前一栏的右侧（首栏则挂在最左）。 */
export function reconcileChatLayout(
  tree: WorkspaceNode | null,
  groupIds: readonly string[],
): WorkspaceNode {
  const wanted = new Set(groupIds);
  let next = tree;
  for (const id of next ? collectLeafIds(next) : []) {
    if (wanted.has(id) || !next) continue;
    next = isWorkspaceLeaf(next) ? null : removeLeaf(next, id);
  }
  if (!next) return defaultChatLayout(groupIds);
  for (const [index, id] of groupIds.entries()) {
    const present = new Set(collectLeafIds(next));
    if (present.has(id)) continue;
    const anchor = [...groupIds.slice(0, index)]
      .reverse()
      .find((candidate) => present.has(candidate));
    const target = anchor ?? collectLeafIds(next)[0];
    next = splitLeafSided(next, target, id, WORKSPACE_SPLIT_DIRECTION.ROW, anchor === undefined);
  }
  return next;
}

/** 在 `targetId` 栏的 `edge` 一侧切出 `newId` 栏；中心不分屏，原样返回。 */
export function splitChatLayout(
  tree: WorkspaceNode,
  targetId: string,
  newId: string,
  edge: WorkspaceDropEdge,
): WorkspaceNode {
  const split = dropEdgeToSplit(edge);
  if (!split) return tree;
  return splitLeafSided(tree, targetId, newId, split.direction, split.newFirst);
}

/** 新栏在 `chatGroups` 里该插的位置：与布局树的先序（左→右、上→下）一致。 */
export function insertIndexOf(tree: WorkspaceNode, newId: string, groupIds: readonly string[]) {
  const known = new Set(groupIds);
  return collectLeafIds(tree)
    .filter((id) => id === newId || known.has(id))
    .indexOf(newId);
}

/** 同方向的嵌套摊平成一排，子块等分。 */
export function flattenChatLayout(node: WorkspaceNode): ChatLayoutRenderNode {
  if (isWorkspaceLeaf(node)) return { kind: "pane", groupId: node.leafId };
  const children = node.children.flatMap((child) => {
    const flat = flattenChatLayout(child);
    return flat.kind === "split" && flat.direction === node.direction ? flat.children : [flat];
  });
  return { kind: "split", direction: node.direction, children };
}

function parseNode(value: unknown, seen: Set<string>): WorkspaceNode | null {
  if (!value || typeof value !== "object") return null;
  const node = value as {
    type?: unknown;
    leafId?: unknown;
    direction?: unknown;
    children?: unknown;
  };
  if (node.type === "leaf") {
    if (typeof node.leafId !== "string" || !node.leafId || seen.has(node.leafId)) return null;
    seen.add(node.leafId);
    return makeWorkspaceLeaf(node.leafId);
  }
  const directions: readonly unknown[] = Object.values(WORKSPACE_SPLIT_DIRECTION);
  if (node.type !== "split" || !directions.includes(node.direction)) return null;
  if (!Array.isArray(node.children) || node.children.length !== SPLIT_CHILD_COUNT) return null;
  const first = parseNode(node.children[0], seen);
  const second = parseNode(node.children[1], seen);
  if (!first || !second) return null;
  return {
    type: "split",
    direction: node.direction as WorkspaceSplitDirection,
    ratio: WORKSPACE_SPLIT_DEFAULT_RATIO,
    children: [first, second],
  };
}

/** 读回持久化的布局树；结构不合法、重复或超过栏数上限时返回 null（退回默认横排）。 */
export function parseChatLayout(value: unknown): WorkspaceNode | null {
  const seen = new Set<string>();
  const tree = parseNode(value, seen);
  return tree && seen.size <= CHAT_GROUPS_MAX ? tree : null;
}
