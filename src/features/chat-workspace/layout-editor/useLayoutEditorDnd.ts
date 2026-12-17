import { useCallback, useMemo } from "react";
import {
  leafKindOf,
  type WorkspaceDropEdge,
  type WorkspaceLeafId,
} from "../../../stores/workspaceLayoutTree";
import { dropWouldOverflow, type BoardSize } from "./boardGeometry";
import { isClosablePaneKind, moveDraftLeaf, showDraftPaneAt } from "./layoutDraftOps";
import { projectDraftLayout } from "./projectDraftLayout";
import type { LayoutDraft } from "./useLayoutDraft";
import { useLayoutDrag, type LayoutDragSource, type LayoutDropTarget } from "./useLayoutDrag";

/**
 * 编辑页的拖放规则：
 * - 磁贴 → 磁贴：重排（中心互换）；
 * - 磁贴 → 托盘：隐藏；
 * - 托盘 → 磁贴：按落点显示。
 *
 * 落到画布前先试算结果，按真实工作区尺寸放不下（会把某块挤到最小宽高以下）就拦下。
 */
export function useLayoutEditorDnd(draft: LayoutDraft, frame: BoardSize) {
  const { state, visibleRoot, move, hidePane, showPaneAt } = draft;

  const onDrop = useCallback(
    (source: LayoutDragSource, target: LayoutDropTarget) => {
      if (source.type === "tile") {
        if (target.type === "tile") {
          move(source.leafId, target.leafId, target.edge);
          return;
        }
        const kind = leafKindOf(source.leafId);
        if (isClosablePaneKind(kind)) hidePane(kind);
        return;
      }
      if (target.type === "tile") showPaneAt(source.kind, target.leafId, target.edge);
    },
    [move, hidePane, showPaneAt],
  );

  const canDrop = useCallback(
    (source: LayoutDragSource, leafId: WorkspaceLeafId, edge: WorkspaceDropEdge) => {
      const next =
        source.type === "tile"
          ? moveDraftLeaf(state, source.leafId, leafId, edge)
          : showDraftPaneAt(state, source.kind, leafId, edge);
      return !dropWouldOverflow(visibleRoot, projectDraftLayout(next.root, next.hidden), frame);
    },
    [state, visibleRoot, frame],
  );

  const handlers = useMemo(() => ({ onDrop, canDrop }), [onDrop, canDrop]);
  return useLayoutDrag(handlers);
}
