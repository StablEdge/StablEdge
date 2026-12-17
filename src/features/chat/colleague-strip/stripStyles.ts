/**
 * 同事提示条的样式（稿 uiux-1118/colleague-inbox/3-同事提示条）。单行细条沿用输入框上方提示条的
 * 尺寸；底色用选中底，和紧贴输入框的「待确认」条（雾块底）区分开。
 */
export const STRIP_CLASS =
  "flex w-full min-w-0 items-center gap-2 rounded-chat-block bg-chat-selected py-1 pl-3 pr-1 text-caption text-fg-secondary";
/** 左侧「同事」/「同事 · N 条」。 */
export const STRIP_LABEL_CLASS =
  "flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium text-chat-selected-fg";
/** 中间那句话：一行，超出截断。 */
export const STRIP_TEXT_CLASS = "min-w-0 flex-1 truncate";
export const STRIP_NAME_CLASS = "font-medium text-fg";
/** 查看 / 展开 / 收起 / 全部标为已读：文字按钮，压到 24px 高以免把细条撑高。 */
export const STRIP_LINK_CLASS =
  "inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-chat-control px-2 text-caption font-medium text-chat-selected-fg transition-colors hover:bg-chat-hover";
export const STRIP_DISMISS_CLASS =
  "grid size-6 shrink-0 place-items-center rounded-chat-control text-fg-subtle transition-colors hover:bg-chat-hover hover:text-fg-secondary";

/**
 * 展开的列表面板：走统一的弹层壳，浮在提示条上方，不挤动消息列表和输入框。
 * `w-0` 配合壳按提示条宽度写入的 min-width，面板正好和提示条一样宽（同技能菜单的做法）。
 */
export const STRIP_LIST_CLASS =
  "flex w-0 flex-col gap-0.5 overflow-hidden rounded-chat-block bg-surface-overlay p-1.5 shadow-chat-pop";
export const STRIP_ROW_CLASS =
  "flex min-w-0 items-center gap-2 rounded-chat-control py-0.5 pl-2 text-caption text-fg-secondary hover:bg-surface-hover";
export const STRIP_ROW_ICON_CLASS = "shrink-0 text-fg-subtle";
export const STRIP_ROW_TIME_CLASS = "shrink-0 whitespace-nowrap tabular-nums text-fg-subtle";
export const STRIP_FOOT_CLASS =
  "mt-1 flex items-center gap-2 border-t border-chat-divider pl-2 pt-1 text-micro text-fg-subtle";
export const STRIP_FOOT_NOTE_CLASS = "min-w-0 flex-1 truncate";
