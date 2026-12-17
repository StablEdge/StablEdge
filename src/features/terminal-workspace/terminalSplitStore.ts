/**
 * 终端区分屏的运行时状态：每块有哪些会话、各自显示哪个、当前块与拖拽落点。
 *
 * 会话的生死仍由 `terminalStore` 管，这里只做归属；`sync` 按会话列表收敛归属，
 * 新会话进当前块，消失的会话移出，空块自动收起（至少留一块）。
 */
import { create } from "zustand";
import { WORKSPACE_DROP_EDGE, type WorkspaceDropEdge } from "../../stores/workspaceLayoutTree";
import type { TabReorderPlacement } from "../../shared/ui/WorkspaceTabBar";
import {
  MAX_TERMINAL_GROUPS,
  TERMINAL_ROOT_GROUP_ID,
  groupIdsOf,
  groupLeaf,
  removeGroup,
  setRatioAt,
  siblingGroupOf,
  splitGroupAt,
  type TerminalSplitNode,
  type TerminalSplitPath,
} from "./terminalSplitTree";

export interface TerminalGroup {
  shellIds: string[];
  activeId: string | null;
}

export interface TerminalDropTarget {
  groupId: string;
  edge: WorkspaceDropEdge;
}

interface SplitLayout {
  tree: TerminalSplitNode;
  groups: Record<string, TerminalGroup>;
  focusedGroupId: string;
}

interface TerminalSplitState extends SplitLayout {
  dropTarget: TerminalDropTarget | null;
  sync: (shellIds: readonly string[]) => void;
  select: (groupId: string, shellId: string) => void;
  focusGroup: (groupId: string) => void;
  /** 让会话所在的块成为当前块并显示它；找不到则不动。 */
  reveal: (shellId: string) => void;
  /** 把会话放进某块（anchor 为空则追加到末尾），同块内即重排。 */
  moveShell: (
    shellId: string,
    groupId: string,
    anchorId: string | null,
    placement: TabReorderPlacement,
  ) => void;
  splitWithShell: (shellId: string, groupId: string, edge: WorkspaceDropEdge) => void;
  /** 把一块的会话全部并到相邻块，不关闭任何终端。 */
  mergeGroup: (groupId: string) => void;
  setRatio: (path: TerminalSplitPath, ratio: number) => void;
  setDropTarget: (target: TerminalDropTarget | null) => void;
}

let groupSeq = 0;

function nextGroupId(): string {
  groupSeq += 1;
  return `group-${groupSeq}`;
}

function initialLayout(): SplitLayout {
  return {
    tree: groupLeaf(TERMINAL_ROOT_GROUP_ID),
    groups: { [TERMINAL_ROOT_GROUP_ID]: { shellIds: [], activeId: null } },
    focusedGroupId: TERMINAL_ROOT_GROUP_ID,
  };
}

export function groupOfShell(
  groups: Record<string, TerminalGroup>,
  shellId: string,
): string | null {
  for (const [id, group] of Object.entries(groups)) {
    if (group.shellIds.includes(shellId)) return id;
  }
  return null;
}

export function canSplitMore(tree: TerminalSplitNode): boolean {
  return groupIdsOf(tree).length < MAX_TERMINAL_GROUPS;
}

/** 从块里拿掉一个会话；拿掉的是正在显示的那个时改显示相邻的。 */
function withoutShell(group: TerminalGroup, shellId: string): TerminalGroup {
  const at = group.shellIds.indexOf(shellId);
  if (at < 0) return group;
  const shellIds = group.shellIds.filter((id) => id !== shellId);
  const activeId =
    group.activeId === shellId
      ? (shellIds[Math.min(at, shellIds.length - 1)] ?? null)
      : group.activeId;
  return { shellIds, activeId };
}

/** 收起空块；只剩一块时保留它。 */
function pruneEmpty(layout: SplitLayout): SplitLayout {
  let { tree, focusedGroupId } = layout;
  const groups = { ...layout.groups };
  for (const id of groupIdsOf(tree)) {
    if (groups[id].shellIds.length > 0 || groupIdsOf(tree).length === 1) continue;
    const sibling = siblingGroupOf(tree, id);
    const next = removeGroup(tree, id);
    if (!next) continue;
    tree = next;
    delete groups[id];
    if (focusedGroupId === id) focusedGroupId = sibling ?? groupIdsOf(tree)[0];
  }
  return { tree, groups, focusedGroupId };
}

function insertAt(
  ids: string[],
  shellId: string,
  anchorId: string | null,
  placement: TabReorderPlacement,
): string[] {
  const rest = ids.filter((id) => id !== shellId);
  const at = anchorId ? rest.indexOf(anchorId) : -1;
  if (at < 0) return [...rest, shellId];
  const index = placement === "before" ? at : at + 1;
  return [...rest.slice(0, index), shellId, ...rest.slice(index)];
}

export const useTerminalSplitStore = create<TerminalSplitState>()((set, get) => ({
  ...initialLayout(),
  dropTarget: null,

  sync: (shellIds) => {
    const state = get();
    const alive = new Set(shellIds);
    const known = new Set<string>();
    let changed = false;
    const groups: Record<string, TerminalGroup> = {};
    for (const [id, group] of Object.entries(state.groups)) {
      let next = group;
      for (const shellId of group.shellIds) {
        if (alive.has(shellId)) known.add(shellId);
        else next = withoutShell(next, shellId);
      }
      if (next !== group) changed = true;
      groups[id] = next;
    }
    const fresh = shellIds.filter((id) => !known.has(id));
    if (fresh.length > 0) {
      const target = groups[state.focusedGroupId];
      groups[state.focusedGroupId] = {
        shellIds: [...target.shellIds, ...fresh],
        activeId: target.activeId ?? fresh[0],
      };
      changed = true;
    }
    if (!changed) return;
    set(pruneEmpty({ tree: state.tree, groups, focusedGroupId: state.focusedGroupId }));
  },

  select: (groupId, shellId) =>
    set((s) => {
      const group = s.groups[groupId];
      if (!group?.shellIds.includes(shellId)) return s;
      if (group.activeId === shellId && s.focusedGroupId === groupId) return s;
      return {
        groups: { ...s.groups, [groupId]: { ...group, activeId: shellId } },
        focusedGroupId: groupId,
      };
    }),

  focusGroup: (groupId) =>
    set((s) =>
      s.focusedGroupId === groupId || !s.groups[groupId] ? s : { focusedGroupId: groupId },
    ),

  reveal: (shellId) => {
    const groupId = groupOfShell(get().groups, shellId);
    if (groupId) get().select(groupId, shellId);
  },

  moveShell: (shellId, groupId, anchorId, placement) =>
    set((s) => {
      const source = groupOfShell(s.groups, shellId);
      const target = s.groups[groupId];
      if (!source || !target) return s;
      const groups = { ...s.groups };
      if (source !== groupId) groups[source] = withoutShell(groups[source], shellId);
      groups[groupId] = {
        shellIds: insertAt(groups[groupId].shellIds, shellId, anchorId, placement),
        activeId: shellId,
      };
      return pruneEmpty({ tree: s.tree, groups, focusedGroupId: groupId });
    }),

  splitWithShell: (shellId, groupId, edge) => {
    const s = get();
    const source = groupOfShell(s.groups, shellId);
    if (!source || !s.groups[groupId]) return;
    if (edge === WORKSPACE_DROP_EDGE.CENTER || !canSplitMore(s.tree)) {
      if (source !== groupId) s.moveShell(shellId, groupId, null, "after");
      return;
    }
    // 一块里只有这一个会话时，拿它在自己身上切块等于什么都没变。
    if (source === groupId && s.groups[source].shellIds.length === 1) return;
    const newId = nextGroupId();
    const groups = {
      ...s.groups,
      [source]: withoutShell(s.groups[source], shellId),
      [newId]: { shellIds: [shellId], activeId: shellId },
    };
    const tree = splitGroupAt(s.tree, groupId, edge, newId);
    set(pruneEmpty({ tree, groups, focusedGroupId: newId }));
  },

  mergeGroup: (groupId) =>
    set((s) => {
      const sibling = siblingGroupOf(s.tree, groupId);
      const group = s.groups[groupId];
      if (!sibling || !group) return s;
      const target = s.groups[sibling];
      const groups = { ...s.groups };
      groups[sibling] = {
        shellIds: [...target.shellIds, ...group.shellIds],
        activeId: group.activeId ?? target.activeId,
      };
      groups[groupId] = { shellIds: [], activeId: null };
      return pruneEmpty({ tree: s.tree, groups, focusedGroupId: sibling });
    }),

  setRatio: (path, ratio) =>
    set((s) => {
      const tree = setRatioAt(s.tree, path, ratio);
      return tree === s.tree ? s : { tree };
    }),

  setDropTarget: (target) =>
    set((s) =>
      s.dropTarget?.groupId === target?.groupId && s.dropTarget?.edge === target?.edge
        ? s
        : { dropTarget: target },
    ),
}));

/** 测试用：回到单块。 */
export function resetTerminalSplit(): void {
  useTerminalSplitStore.setState({ ...initialLayout(), dropTarget: null });
}
