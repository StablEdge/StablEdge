/** 通知行内操作按钮（标为已读 / 忽略 / 打开等）的统一样式。 */
export const NOTIFICATION_ROW_ACTION_CLASS =
  "rounded-md px-2 py-1 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50";

export const NOTIFICATION_ROW_CLASS =
  "flex items-start gap-3 border-b border-line px-5 py-3 last:border-b-0";

/** 可在下方展开详情的行：外层 li 只管分隔线，内层沿用行布局。 */
export const NOTIFICATION_EXPANDABLE_ITEM_CLASS = "border-b border-line last:border-b-0";
export const NOTIFICATION_EXPANDABLE_ROW_CLASS = "flex items-start gap-3 px-5 py-3";

/** 展开 / 收起中的主按钮（设计稿：展开后「收起」高亮）。 */
export const NOTIFICATION_ROW_ACTIVE_ACTION_CLASS =
  "rounded-md bg-brand-500 px-2 py-1 text-caption text-on-accent transition-colors hover:bg-brand-600 disabled:opacity-50";

export function unreadDotClass(unread: boolean): string {
  return `mt-1.5 h-2 w-2 shrink-0 rounded-full ${unread ? "bg-brand-500" : "bg-transparent"}`;
}
