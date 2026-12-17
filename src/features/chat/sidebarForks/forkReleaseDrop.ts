/**
 * 把 fork 子行拖出分组 = 释放为独立对话（Q345）。只在光标越过分组上下边界、且仍在分组
 * 这一列的左右范围内时给出落点；在分组里面松手保持原样。落点元素是分组下方的蓝线，
 * `contextReferenceDrag` 给它打上 `data-drop-active` 后蓝线和提示才显示出来。
 */
import type { DragDropCandidate } from "../../../platform/contextReferenceDrag";

export function forkReleaseCandidate(
  group: HTMLElement | null,
  line: HTMLElement | null,
  x: number,
  y: number,
  release: () => void,
): DragDropCandidate | null {
  if (!group || !line) return null;
  const rect = group.getBoundingClientRect();
  const insideColumn = x >= rect.left && x <= rect.right;
  const outsideGroup = y < rect.top || y > rect.bottom;
  return insideColumn && outsideGroup ? { element: line, drop: release } : null;
}
