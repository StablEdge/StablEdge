/**
 * 宽度手柄抓手的位置与标签数据（视觉见 ColumnHandleGrip，交互见 ChatColumnResizeHandles）。
 */
import { chatColumnWidthLimit, type ChatColumnLimit } from "./columnResize";

/**
 * 抓手垂直位置的 CSS 变量，写在覆盖层上。ColumnHandleGrip 的 class 里以字面量
 * `top-[var(--chat-column-grip-y,50%)]` 引用（Tailwind 只认字面量），改名要两边一起改。
 */
export const CHAT_COLUMN_GRIP_Y_VAR = "--chat-column-grip-y";
/** 抓手中心可去的范围（占列高的比例）。 */
export const CHAT_COLUMN_GRIP_Y_MIN = 0.1;
export const CHAT_COLUMN_GRIP_Y_MAX = 0.9;

/** idle：没在拖；active：正在拖这一侧；mirror：正在拖另一侧（本侧只出镜像抓手）。 */
export type ColumnHandleVisual = "idle" | "active" | "mirror";

export interface ColumnHandleLabel {
  width: number;
  limit: ChatColumnLimit;
}

export function columnHandleLabel(width: number, availPx: number): ColumnHandleLabel {
  const rounded = Math.round(width);
  return { width: rounded, limit: chatColumnWidthLimit(rounded, availPx) };
}

/** 抓手跟着指针高度走：按覆盖层（即列）高度折成比例，夹在 10%～90%，直接写 CSS 变量，不经 React。 */
export function trackColumnGripY(overlay: HTMLElement | null, clientY: number): void {
  if (!overlay) return;
  const { top, height } = overlay.getBoundingClientRect();
  if (!(height > 0)) return;
  const ratio = Math.min(
    CHAT_COLUMN_GRIP_Y_MAX,
    Math.max(CHAT_COLUMN_GRIP_Y_MIN, (clientY - top) / height),
  );
  overlay.style.setProperty(CHAT_COLUMN_GRIP_Y_VAR, `${(ratio * 100).toFixed(2)}%`);
}
