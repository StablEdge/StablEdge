/** 云知识库顶栏与空态共用的按钮样式（稿面：次按钮描边、主按钮品牌色，高 30px）。 */
export const CLOUD_ICON_BUTTON_CLASS =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40";
export const CLOUD_SECONDARY_BUTTON_CLASS =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40";
export const CLOUD_PRIMARY_BUTTON_CLASS =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-brand-500 px-3 text-caption font-medium text-on-accent transition-colors hover:bg-brand-600 disabled:opacity-40";
/** 行 / 卡片上悬停才出现的小图标按钮（下载、更多）；键盘聚焦时也显示。 */
export const CLOUD_ROW_ACTION_CLASS =
  "inline-flex h-7 w-7 items-center justify-center rounded-md text-fg-muted opacity-0 transition-colors hover:bg-surface-active hover:text-fg focus-visible:opacity-100 group-hover:opacity-100";
