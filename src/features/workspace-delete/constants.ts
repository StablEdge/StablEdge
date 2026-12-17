/**
 * 删除项目确认框正文的视觉 token：设计稿 §3.3。
 * 外壳、按钮与图标块在 `shared/ui/dangerConfirmConstants`（L13 统一）。
 */
export const DELETE_SECTION_HEADING_CLASS = "mb-1.5 text-caption text-fg-subtle";

export const DELETE_LIST_CLASS = "flex flex-col gap-1.5 text-body text-fg-secondary";

export const DELETE_LIST_ITEM_CLASS = "flex items-start gap-2 leading-normal";

/** 列表行图标：14px，往下压 3px 与首行文字对齐。 */
export const DELETE_LIST_ICON_SIZE = 14;
export const DELETE_LIST_ICON_CLASS = "mt-[3px] shrink-0";

/** 「不会删除」块：浅底 + 描边，把「保留在磁盘上」跟上面的红叉分开。 */
export const DELETE_KEEP_BOX_CLASS =
  "rounded-lg border border-line bg-surface-elevated px-3 py-2.5";

export const DELETE_KEEP_PATH_CLASS = "font-mono text-caption text-fg-secondary break-all";

export const DELETE_HINT_CLASS = "text-caption text-fg-subtle";
