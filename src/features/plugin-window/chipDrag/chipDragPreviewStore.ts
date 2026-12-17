/**
 * 壳页里的拖拽预览状态（指针在本插件窗口内时由壳页画，离开后隐藏、交主窗口画）。
 * 坐标来自宿主读的系统光标（`plugin_chip_drag_poll.over_self`），不来自插件。
 */
import type { PluginChatChipDecl } from "../../chat/plugin-chip-drag/pluginChipPort";
import type { PluginChipDragPoint } from "../../../platform/pluginChipDrag";

export interface ChipDragPreviewState {
  decl: PluginChatChipDecl | null;
  /** `null`：不在本窗口内（或还没读到光标），不画。 */
  point: PluginChipDragPoint | null;
}

const IDLE: ChipDragPreviewState = { decl: null, point: null };

let state: ChipDragPreviewState = IDLE;
const listeners = new Set<() => void>();

function publish(next: ChipDragPreviewState): void {
  if (next.decl === state.decl && samePoint(next.point, state.point)) return;
  state = next;
  for (const listener of listeners) listener();
}

function samePoint(a: PluginChipDragPoint | null, b: PluginChipDragPoint | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y;
}

export const chipDragPreview = {
  show(decl: PluginChatChipDecl): void {
    publish({ decl, point: null });
  },
  moveTo(point: PluginChipDragPoint | null): void {
    if (!state.decl) return;
    publish({ decl: state.decl, point });
  },
  hide(): void {
    publish(IDLE);
  },
  get(): ChipDragPreviewState {
    return state;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export type ChipDragPreviewSink = Pick<typeof chipDragPreview, "show" | "moveTo" | "hide">;
