/**
 * 不可恢复操作确认框（`DangerConfirmDialog`）的视觉 token：设计稿 §3.3 / L13。
 * 取消是弱档且默认聚焦，Enter 不会误删；确认是唯一的实心红底按钮。
 * 「重置用户数据」自带确认短语、不走这个组件，但按钮和图标块也用这里的 token。
 */
export const DANGER_DIALOG_WIDTH_CLASS = "w-[28.75rem]";

export const DANGER_CANCEL_BUTTON_CLASS =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-chat-control px-3 py-1.5 text-caption font-medium text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40";

export const DANGER_CONFIRM_BUTTON_CLASS =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-chat-control bg-danger px-3 py-1.5 text-caption font-medium text-on-danger transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40";

/** 标题左侧的危险图标块。 */
export const DANGER_ICON_TILE_CLASS =
  "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-danger-soft text-danger";

export const DANGER_TITLE_ICON_SIZE = 18;
