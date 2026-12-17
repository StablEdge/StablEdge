import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import {
  WORKSPACE_DROP_EDGE_BAND,
  leafKindOf,
  resolveWorkspaceDropEdge,
  type WorkspaceDropEdge,
  type WorkspaceLeafId,
} from "../../../stores/workspaceLayoutTree";
import { TILE_DRAG_THRESHOLD_PX } from "./constants";
import { isClosablePaneKind, type DraftPaneKind } from "./layoutDraftOps";

export const LAYOUT_TILE_ATTR = "data-layout-tile-id";
export const LAYOUT_TRAY_ATTR = "data-layout-tray";

/**
 * 从托盘拖回画布时的感应带：取 0.5 让整块都落在某条边上。
 *
 * 中心落点对磁贴之间是「互换」，对托盘里的板块没有意义（它原本不在画布上）。
 */
const TRAY_SOURCE_EDGE_BAND = 0.5;

export type LayoutDragSource =
  | { type: "tile"; leafId: WorkspaceLeafId }
  | { type: "tray"; kind: DraftPaneKind };

export type LayoutDropTarget =
  | {
      type: "tile";
      leafId: WorkspaceLeafId;
      edge: WorkspaceDropEdge;
      /** 放下去会把某块挤到最小尺寸以下：不提亮、松手不生效。 */
      blocked: boolean;
    }
  | { type: "tray" };

export interface LayoutDragHandlers {
  onDrop: (source: LayoutDragSource, target: LayoutDropTarget) => void;
  /** 返回 false 表示该落点放不下。 */
  canDrop: (source: LayoutDragSource, leafId: WorkspaceLeafId, edge: WorkspaceDropEdge) => boolean;
}

export interface LayoutDragState {
  source: LayoutDragSource;
  label: string;
  x: number;
  y: number;
  target: LayoutDropTarget | null;
}

function resolveTarget(
  x: number,
  y: number,
  source: LayoutDragSource,
  canDrop: LayoutDragHandlers["canDrop"],
): LayoutDropTarget | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;
  if (hit.closest(`[${LAYOUT_TRAY_ATTR}]`)) {
    if (source.type !== "tile") return null;
    return isClosablePaneKind(leafKindOf(source.leafId)) ? { type: "tray" } : null;
  }
  const tile = hit.closest<HTMLElement>(`[${LAYOUT_TILE_ATTR}]`);
  const leafId = tile?.getAttribute(LAYOUT_TILE_ATTR);
  if (!tile || !leafId) return null;
  if (source.type === "tile" && source.leafId === leafId) return null;
  const rect = tile.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const band = source.type === "tray" ? TRAY_SOURCE_EDGE_BAND : WORKSPACE_DROP_EDGE_BAND;
  const edge = resolveWorkspaceDropEdge(
    (x - rect.left) / rect.width,
    (y - rect.top) / rect.height,
    band,
  );
  return { type: "tile", leafId, edge, blocked: !canDrop(source, leafId, edge) };
}

/**
 * 编辑页统一的拖拽：画布磁贴之间互拖、磁贴拖进托盘（隐藏）、托盘拖回画布（显示）。
 *
 * 监听挂在 window 上而不是 pointer capture：拖动会跨越画布与底栏两个组件，命中判定统一
 * 用 `elementFromPoint` 找 data 属性，组件之间不必互相传 ref。
 */
export function useLayoutDrag(handlers: LayoutDragHandlers) {
  const [drag, setDrag] = useState<LayoutDragState | null>(null);
  const handlersRef = useRef(handlers);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  useEffect(() => () => cleanupRef.current?.(), []);

  const start = useCallback(
    (event: PointerEvent<HTMLElement>, source: LayoutDragSource, label: string) => {
      if (event.button !== 0) return;
      event.preventDefault();
      cleanupRef.current?.();
      const startX = event.clientX;
      const startY = event.clientY;
      let current: LayoutDragState | null = null;

      const onMove = (e: globalThis.PointerEvent) => {
        if (
          !current &&
          Math.hypot(e.clientX - startX, e.clientY - startY) < TILE_DRAG_THRESHOLD_PX
        ) {
          return;
        }
        current = {
          source,
          label,
          x: e.clientX,
          y: e.clientY,
          target: resolveTarget(e.clientX, e.clientY, source, handlersRef.current.canDrop),
        };
        setDrag(current);
      };
      const finish = (drop: boolean) => {
        cleanup();
        const target = current?.target;
        if (drop && target && !(target.type === "tile" && target.blocked)) {
          handlersRef.current.onDrop(source, target);
        }
        setDrag(null);
      };
      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        cleanupRef.current = null;
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      cleanupRef.current = cleanup;
    },
    [],
  );

  return { drag, start };
}
