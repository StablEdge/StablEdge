import {
  WORKSPACE_SPLIT_DIRECTION,
  collectEditorPaneIds,
  editorLeafId,
  hasLeaf,
  isWorkspaceLeaf,
  type WorkspaceBranch,
  type WorkspaceNode,
} from "../../../stores/workspaceLayoutTree";

/** 布局树分支里左侧子节点的下标（横排分支：0 = 左，1 = 右）。 */
const LEFT_CHILD = 0;
const RIGHT_CHILD = 1;

/**
 * 找出紧挨在某个编辑分屏组右边的编辑分屏组，没有就返回 null。
 *
 * 从该分屏组所在的叶子往根走，遇到「它在左半边」的横排分支，就看右半边里有没有编辑
 * 分屏组：有则取视觉顺序上的第一个（最靠左上的那个）；右半边只有文件区、对话区这类
 * 非编辑块时继续往上找。竖排分支和「它在右半边」的分支都不算右边。
 */
export function findRightEditorPaneId(root: WorkspaceNode, paneId: string): string | null {
  const leafId = editorLeafId(paneId);
  if (!hasLeaf(root, leafId)) return null;
  // 先记下从根到叶子沿途的分支，再自下而上找，保证取到的是离得最近的那一侧。
  const ancestors: Array<{ branch: WorkspaceBranch; side: number }> = [];
  let node = root;
  while (!isWorkspaceLeaf(node)) {
    const side = hasLeaf(node.children[LEFT_CHILD], leafId) ? LEFT_CHILD : RIGHT_CHILD;
    ancestors.push({ branch: node, side });
    node = node.children[side];
  }
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const { branch, side } = ancestors[index];
    if (branch.direction !== WORKSPACE_SPLIT_DIRECTION.ROW || side !== LEFT_CHILD) continue;
    const candidate = collectEditorPaneIds(branch.children[RIGHT_CHILD])[0];
    if (candidate) return candidate;
  }
  return null;
}
