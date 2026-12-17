/**
 * 对话行接入多选：Ctrl / ⌘ + 左键切换选中，Shift + 左键从锚点圈选区间（见 `threadRange`），
 * 普通左键清空选区后打开对话；拖拽时选中行带上整批；右键时决定弹单条菜单还是批量菜单。
 */
import { useContext, type MouseEvent } from "react";
import { isSelectionToggleClick } from "../../../shared/ui/selection";
import { SidebarSelectionContext } from "./sidebarSelectionContext";
import { batchIdsFor, useSidebarSelectionStore } from "./sidebarSelectionStore";
import { rangeFromAnchor, setSelectionAnchor } from "./threadRange";

export function useThreadRowSelection(threadId: string, onSwitch: (id: string) => void) {
  const scope = useContext(SidebarSelectionContext);
  const selected = useSidebarSelectionStore((s) => s.ids.includes(threadId));

  /** 普通点击：清空选区并打开对话（行尾状态位等也走这里）。 */
  const switchTo = (id: string) => {
    if (scope) setSelectionAnchor(scope.scope, id);
    useSidebarSelectionStore.getState().clear();
    onSwitch(id);
  };

  const onClick = (e: MouseEvent<HTMLElement>) => {
    if (!scope || (!e.shiftKey && !isSelectionToggleClick(e))) {
      switchTo(threadId);
      return;
    }
    e.preventDefault();
    const store = useSidebarSelectionStore.getState();
    const range = e.shiftKey ? rangeFromAnchor(scope.scope, threadId, e.currentTarget) : null;
    if (range) {
      // Ctrl+Shift 在已有选区上追加区间；单按 Shift 换成这段区间。锚点不动。
      const kept = isSelectionToggleClick(e) && store.scope === scope.scope ? store.ids : [];
      store.replace([...kept.filter((id) => !range.includes(id)), ...range], scope.scope);
      return;
    }
    // Ctrl 点击，或没有可用锚点的 Shift 点击：切换这一项并以它为新锚点。
    store.toggle(threadId, scope.scope);
    setSelectionAnchor(scope.scope, threadId);
  };

  /** 右键时的批量范围：本行在多选里就是整批，否则右键别的行会先清掉选区。 */
  const menuBatch = (): string[] => {
    const batch = batchIdsFor(threadId);
    if (batch.length === 1) useSidebarSelectionStore.getState().clear();
    return batch;
  };

  const createFolderFor = (ids: readonly string[]) => {
    if (!scope?.createFolderWith || !scope.groupable) return undefined;
    const groupable = scope.groupable(ids);
    if (groupable.length === 0) return undefined;
    const create = scope.createFolderWith;
    return () => {
      useSidebarSelectionStore.getState().clear();
      create(groupable);
    };
  };

  /** 整批移动到分组：只动能分组的那些（置顶对话固定在根层）。 */
  const moveAllFor = (
    ids: readonly string[],
    onMoveToFolder: ((threadId: string, folderId: string | null) => void) | undefined,
  ) => {
    if (!onMoveToFolder || !scope?.groupable) return undefined;
    const groupable = scope.groupable(ids);
    if (groupable.length === 0) return undefined;
    return (folderId: string) => {
      useSidebarSelectionStore.getState().clear();
      for (const id of groupable) onMoveToFolder(id, folderId);
    };
  };

  return {
    selected,
    onClick,
    switchTo,
    menuBatch,
    createFolderFor,
    moveAllFor,
    dragIds: () => batchIdsFor(threadId),
  };
}
