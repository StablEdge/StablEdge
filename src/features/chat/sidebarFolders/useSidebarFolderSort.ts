/**
 * 项目内分组的整组拖动换位（0051）：按住分组标题行拖动，在同一项目的分组之间调整顺序。
 *
 * 复用项目拖动排序的那套指针状态机与落点规则（`workspaceSortDrag` / `sortDropModel`）：
 * 过阈值才进入拖拽、画插入线、Esc 取消、吞掉松手后的 click；置顶分组与普通分组各自成段，
 * 拖动不改置顶状态。新顺序写进 `sidebarFolderStore`（随它一起持久化到本机）。
 * 与对话拖拽、项目排序互斥（`SIDEBAR_DRAG_KIND.folderSort`）。
 */
import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import {
  PRIMARY_POINTER_BUTTON,
  SIDEBAR_DRAG_KIND,
  SORT_HANDLE_EXCLUDED_SELECTOR,
} from "../../workspace-order/constants";
import type { SortItem } from "../../workspace-order/sortDropModel";
import { startWorkspaceSortDrag, type SortAttrs } from "../../workspace-order/workspaceSortDrag";
import {
  SIDEBAR_FOLDER_SORT_HANDLE_ATTR,
  SIDEBAR_FOLDER_SORT_ITEM_ATTR,
  SIDEBAR_FOLDER_SORT_LIST_ATTR,
} from "./constants";
import { useSidebarFolderStore, type SidebarFolder } from "./sidebarFolderStore";

const FOLDER_SORT_ATTRS: SortAttrs = {
  item: SIDEBAR_FOLDER_SORT_ITEM_ATTR,
  handle: SIDEBAR_FOLDER_SORT_HANDLE_ATTR,
};

/** 挂到分组上的排序属性：`item` 打在整块分组，`handle` 打在标题行。 */
export interface SidebarFolderSortBinding {
  item: Record<string, string>;
  handle: {
    [SIDEBAR_FOLDER_SORT_HANDLE_ATTR]: string;
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  };
}

/** 排序范围容器（项目抽屉内容区）要打的属性。 */
export function sidebarFolderSortListProps(workspaceUuid: string): Record<string, string> {
  return { [SIDEBAR_FOLDER_SORT_LIST_ATTR]: workspaceUuid };
}

/** `orderedFolders` 是当前显示顺序（置顶段在前）。 */
export function useSidebarFolderSort(
  workspaceUuid: string,
  orderedFolders: readonly SidebarFolder[],
): (folder: SidebarFolder) => SidebarFolderSortBinding {
  const itemsRef = useRef<SortItem[]>([]);
  useEffect(() => {
    itemsRef.current = orderedFolders.map((folder) => ({ uuid: folder.id, pinned: folder.pinned }));
  }, [orderedFolders]);

  return useCallback(
    (folder: SidebarFolder): SidebarFolderSortBinding => ({
      item: { [SIDEBAR_FOLDER_SORT_ITEM_ATTR]: folder.id },
      handle: {
        [SIDEBAR_FOLDER_SORT_HANDLE_ATTR]: folder.id,
        onPointerDown: (event) => {
          if (event.button !== PRIMARY_POINTER_BUTTON) return;
          const target = event.target;
          // 右键菜单经 portal 渲染，React 事件仍会冒泡到这里：只认手柄 DOM 内的按下。
          if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
          if (target.closest(SORT_HANDLE_EXCLUDED_SELECTOR)) return;
          const list = event.currentTarget.closest<HTMLElement>(
            `[${SIDEBAR_FOLDER_SORT_LIST_ATTR}]`,
          );
          if (!list) return;
          startWorkspaceSortDrag(event.clientX, event.clientY, {
            sourceUuid: folder.id,
            label: folder.name,
            list,
            getItems: () => itemsRef.current,
            onDrop: (ids) => {
              // 先乐观换位再写宿主；宿主失败时 store 提示并退回。
              void useSidebarFolderStore.getState().reorderFolders(workspaceUuid, ids);
            },
            attrs: FOLDER_SORT_ATTRS,
            kind: SIDEBAR_DRAG_KIND.folderSort,
          });
        },
      },
    }),
    [workspaceUuid],
  );
}
