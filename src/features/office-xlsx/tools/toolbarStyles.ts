/** 表格工具栏的按钮样式（稿 1）：28px 高的图标按钮，按下 / 展开时品牌浅底。 */
export const TOOLBAR_BUTTON_CLASS = [
  "inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded px-1.5",
  "text-caption text-fg-secondary transition-colors",
  "hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-40",
  "aria-pressed:bg-brand-50 aria-pressed:text-brand-600",
  "aria-expanded:bg-surface-hover",
].join(" ");

export const TOOLBAR_SELECT_CLASS = [
  "h-7 rounded-md border border-line bg-surface-elevated px-1.5",
  "text-caption text-fg outline-none transition-colors focus:border-brand-400",
  "disabled:opacity-40",
].join(" ");

export const TOOLBAR_SEPARATOR_CLASS = "mx-1 h-4 w-px shrink-0 bg-line";
