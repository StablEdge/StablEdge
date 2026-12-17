/**
 * 「标签拖到某块的某条边」的公共命中判定与高亮位置；编辑器分屏、终端块、对话栏共用。
 *
 * 命中统一走 `elementFromPoint` + 块元素上的 data 属性，跟布局树的形状无关；落在任一
 * 标签栏上不算（交给标签栏自己的插入逻辑）。
 */
import {
  TAB_DROP_EDGE_BAND,
  WORKSPACE_DROP_EDGE,
  resolveWorkspaceDropEdge,
  type WorkspaceDropEdge,
} from "../../stores/workspaceLayoutTree";
import { TAB_BAR_ATTR_SELECTOR } from "./tabDropGeometry";

export interface PaneDropHit {
  paneId: string;
  edge: WorkspaceDropEdge;
}

/** 光标下是哪一块（带 `paneAttr` 属性的元素）、靠近哪条边；标签栏上或不在块上返回 null。 */
export function paneDropEdgeAt(
  x: number,
  y: number,
  paneAttr: string,
  band: number = TAB_DROP_EDGE_BAND,
): PaneDropHit | null {
  const el = document.elementFromPoint(x, y);
  if (!el || el.closest(TAB_BAR_ATTR_SELECTOR)) return null;
  const paneEl = el.closest<HTMLElement>(`[${paneAttr}]`);
  const paneId = paneEl?.getAttribute(paneAttr);
  if (!paneEl || !paneId) return null;
  const rect = paneEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    paneId,
    edge: resolveWorkspaceDropEdge(
      (x - rect.left) / rect.width,
      (y - rect.top) / rect.height,
      band,
    ),
  };
}

/** 落点边 → 高亮覆盖层的位置类名（半区提示新块落在哪一侧；中心为整块）。 */
export function dropZoneClass(edge: WorkspaceDropEdge): string {
  switch (edge) {
    case WORKSPACE_DROP_EDGE.LEFT:
      return "left-0 top-0 bottom-0 w-1/2";
    case WORKSPACE_DROP_EDGE.RIGHT:
      return "right-0 top-0 bottom-0 w-1/2";
    case WORKSPACE_DROP_EDGE.TOP:
      return "left-0 right-0 top-0 h-1/2";
    case WORKSPACE_DROP_EDGE.BOTTOM:
      return "left-0 right-0 bottom-0 h-1/2";
    default:
      return "inset-0";
  }
}
