/**
 * 输入框上方停靠条的共用样式：胶囊和泡泡本身在 `dock-chips/`，这里留各行泡泡明细
 * 和按钮共用的类名与图标尺寸。
 */

/** 停靠条里的按钮只有主 / 次 / 危险 / 图标四种，固定 22px 高、靠右（定义在 dock-chips）。 */
export { DOCK_BUTTON } from "./dock-chips/constants";

/** 泡泡明细里的清单行：当前项只铺主色浅底，完成项划线置灰。 */
export const DOCK_LIST_ROW =
  "flex items-center gap-2 rounded-chat-control px-1.5 py-1 text-caption";
export const DOCK_LIST_ROW_NOW = "bg-chat-selected";
export const DOCK_LIST_TEXT_NOW = "font-medium text-fg";
export const DOCK_LIST_TEXT_DONE = "text-fg-subtle line-through";
export const DOCK_LIST_TEXT = "text-fg-muted";
export const DOCK_LIST_ICON_NOW = "shrink-0 text-chat-selected-fg";
export const DOCK_LIST_ICON = "shrink-0 text-fg-subtle";
/** 胶囊、泡泡表头、泡泡列表的图标统一 14。 */
export const DOCK_LIST_ICON_SIZE = 14;
/** 停靠条里的图标（状态转圈、记忆按钮）。 */
export const DOCK_ROW_ICON_SIZE = 14;

/** 迷你进度条：进行中主色，全部完成转灰。 */
export const DOCK_PROGRESS_TRACK = "h-1 w-12 overflow-hidden rounded-full bg-chat-divider";
export const DOCK_PROGRESS_FILL = "block h-full rounded-full transition-[width] duration-300";
export const DOCK_PROGRESS_FILL_RUN = "bg-brand";
export const DOCK_PROGRESS_FILL_DONE = "bg-fg-muted";

const PERCENT = 100;

export interface DockProgressProps {
  done: number;
  total: number;
}

/** 计划、待办共用的迷你进度条（读屏读旁边的「n/m」，这里不重复）。 */
export function DockProgress({ done, total }: DockProgressProps) {
  const percent = total > 0 ? Math.round((done / total) * PERCENT) : 0;
  const fill = total > 0 && done === total ? DOCK_PROGRESS_FILL_DONE : DOCK_PROGRESS_FILL_RUN;
  return (
    <span className={`block ${DOCK_PROGRESS_TRACK}`} aria-hidden>
      <span className={`${DOCK_PROGRESS_FILL} ${fill}`} style={{ width: `${percent}%` }} />
    </span>
  );
}
