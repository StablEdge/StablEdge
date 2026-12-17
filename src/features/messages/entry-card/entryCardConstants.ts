/**
 * 条目详情公用外观的样式（界面稿 v2 的 card / label）。消息中心的待办、定时详情和定时工作流详情共用；
 * 放在消息中心目录外，StablEdge Me 剥掉消息中心后定时工作流详情照常可用（D12b F6）。
 */

/** 任务卡、运行卡的外框。 */
export const ENTRY_CARD_CLASS =
  "space-y-3 rounded-xl border border-line-hairline bg-surface-elevated p-4";
/** 卡片里一段文字的小标题。 */
export const ENTRY_FIELD_LABEL_CLASS = "text-micro text-fg-subtle";
/** 卡片里一段文字的正文。 */
export const ENTRY_FIELD_TEXT_CLASS = "whitespace-pre-wrap break-words text-body text-fg";
/** 卡片底部按钮行。 */
export const ENTRY_ACTION_ROW_CLASS = "flex flex-wrap items-center gap-1 pt-1";
