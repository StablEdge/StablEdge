/**
 * 侧栏项目列表的拖动排序接线：列表容器打范围标记，每个项目抽屉拿到
 * 「整块标记 + 标题行手柄」两组属性。落点规则见 `sortDropModel`，指针状态机见
 * `workspaceSortDrag`；这里只负责把它们与 store、i18n 连起来。
 */
import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../platform/log";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  PRIMARY_POINTER_BUTTON,
  SORT_HANDLE_EXCLUDED_SELECTOR,
  WORKSPACE_SORT_HANDLE_ATTR,
  WORKSPACE_SORT_ITEM_ATTR,
  WORKSPACE_SORT_LIST_ATTR,
} from "./constants";
import type { SortItem } from "./sortDropModel";
import { startWorkspaceSortDrag } from "./workspaceSortDrag";

interface SortableWorkspace {
  uuid: string;
  name: string;
  is_pinned: boolean;
}

/** 挂到项目抽屉上的排序属性：`item` 打在整块抽屉，`handle` 打在标题行。 */
export interface WorkspaceSortBinding {
  item: Record<string, string>;
  handle: {
    [WORKSPACE_SORT_HANDLE_ATTR]: string;
    "aria-description": string;
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  };
}

export interface WorkspaceSortList {
  listRef: React.RefObject<HTMLDivElement | null>;
  listProps: Record<string, string>;
  bind: (uuid: string, name: string) => WorkspaceSortBinding;
}

/** `workspaces` 为空（清单尚未加载）时按没有可排序项目处理。 */
export function useWorkspaceSortList(
  workspaces: readonly SortableWorkspace[] | undefined,
): WorkspaceSortList {
  const { t } = useTranslation("workspace");
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemsRef = useRef<SortItem[]>([]);
  useEffect(() => {
    itemsRef.current = (workspaces ?? []).map((ws) => ({ uuid: ws.uuid, pinned: ws.is_pinned }));
  }, [workspaces]);

  const onDrop = useCallback((uuids: string[]) => {
    void useWorkspaceStore
      .getState()
      .setOrder(uuids)
      .catch((error: unknown) => logger.warn("项目排序写入失败，已恢复原顺序", error));
  }, []);

  const hint = t("sidebar.dragToReorder");
  const bind = useCallback(
    (uuid: string, name: string): WorkspaceSortBinding => ({
      item: { [WORKSPACE_SORT_ITEM_ATTR]: uuid },
      handle: {
        [WORKSPACE_SORT_HANDLE_ATTR]: uuid,
        "aria-description": hint,
        onPointerDown: (event) => {
          const list = listRef.current;
          if (event.button !== PRIMARY_POINTER_BUTTON || !list) return;
          const target = event.target;
          // 右键菜单经 portal 渲染，React 事件仍会冒泡到这里：只认手柄 DOM 内的按下。
          if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
          if (target.closest(SORT_HANDLE_EXCLUDED_SELECTOR)) return;
          startWorkspaceSortDrag(event.clientX, event.clientY, {
            sourceUuid: uuid,
            label: name,
            list,
            getItems: () => itemsRef.current,
            onDrop,
          });
        },
      },
    }),
    [hint, onDrop],
  );

  return { listRef, listProps: { [WORKSPACE_SORT_LIST_ATTR]: "" }, bind };
}
