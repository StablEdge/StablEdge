/**
 * Office 确认框（未保存确认、保存冲突确认、通用选择框 OfficeChoiceDialog）共用的按钮样式。两个框会叠在一起出现，
 * 按钮的尺寸、颜色必须一致。
 */

const OFFICE_DIALOG_BUTTON_BASE =
  "rounded-lg px-4 py-2 text-body transition-colors disabled:cursor-not-allowed disabled:opacity-50";

/** 取消：不改变任何东西。 */
export const OFFICE_DIALOG_CANCEL_CLASS = `${OFFICE_DIALOG_BUTTON_BASE} text-fg-muted hover:bg-surface-hover hover:text-fg`;

/** 会丢掉修改的选择（不保存、放弃我的修改、覆盖对方的改动）。 */
export const OFFICE_DIALOG_DANGER_CLASS = `${OFFICE_DIALOG_BUTTON_BASE} text-danger hover:bg-surface-hover`;

/** 主操作（保存）。 */
export const OFFICE_DIALOG_PRIMARY_CLASS =
  "rounded-lg bg-brand-500 px-4 py-2 text-body text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
