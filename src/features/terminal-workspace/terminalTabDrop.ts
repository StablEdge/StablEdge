/**
 * 终端标签拖出标签栏后的落点：四边在该侧切出新块，中心把会话挪进那块。
 *
 * 命中判定与编辑器分屏一样走 `elementFromPoint`，只认终端块；落在任何标签栏上交给
 * 标签栏自己的插入逻辑。
 */
import { WORKSPACE_DROP_EDGE } from "../../stores/workspaceLayoutTree";
import { paneDropEdgeAt } from "../../shared/ui/paneDropZone";
import {
  canSplitMore,
  groupOfShell,
  useTerminalSplitStore,
  type TerminalDropTarget,
} from "./terminalSplitStore";

export const TERMINAL_GROUP_ATTR = "data-terminal-group-id";
const TERMINAL_TAB_BAR_PREFIX = "terminal-group:";

export function terminalTabBarId(groupId: string): string {
  return `${TERMINAL_TAB_BAR_PREFIX}${groupId}`;
}

export function groupIdOfTabBar(barId: string): string | null {
  return barId.startsWith(TERMINAL_TAB_BAR_PREFIX)
    ? barId.slice(TERMINAL_TAB_BAR_PREFIX.length)
    : null;
}

function dropTargetFromPoint(shellId: string, x: number, y: number): TerminalDropTarget | null {
  const hit = paneDropEdgeAt(x, y, TERMINAL_GROUP_ATTR);
  if (!hit) return null;
  const groupId = hit.paneId;
  const { tree, groups } = useTerminalSplitStore.getState();
  const source = groupOfShell(groups, shellId);
  const edge = canSplitMore(tree) ? hit.edge : WORKSPACE_DROP_EDGE.CENTER;
  if (source === groupId) {
    if (edge === WORKSPACE_DROP_EDGE.CENTER) return null;
    if ((groups[groupId]?.shellIds.length ?? 0) <= 1) return null;
  }
  return { groupId, edge };
}

export function onTerminalTabDragMove(shellId: string, x: number, y: number): void {
  useTerminalSplitStore.getState().setDropTarget(dropTargetFromPoint(shellId, x, y));
}

export function onTerminalTabDrop(shellId: string, x: number, y: number): boolean {
  const target = dropTargetFromPoint(shellId, x, y);
  const store = useTerminalSplitStore.getState();
  store.setDropTarget(null);
  if (!target) return false;
  store.splitWithShell(shellId, target.groupId, target.edge);
  return true;
}

export function onTerminalTabDragEnd(): void {
  useTerminalSplitStore.getState().setDropTarget(null);
}
