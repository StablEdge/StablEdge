/**
 * 时间线、镜像行、批量条与逐条确认导航条的样式（UIUX 方案二定稿）。全部用语义 token，
 * 能复用的从产物抽屉 / 问题表现有常量派生。
 */
import { QUESTION_FILTER_COUNT_CLASS, QUESTION_SLAVE_ROW_CLASS } from "./constants";

/** 组头里的折叠按钮：占满组头剩余宽度，文字左对齐。 */
export const TIMELINE_TOGGLE_CLASS = "flex min-w-0 flex-1 items-center gap-1.5 text-left";
export const TIMELINE_CHEVRON_COLLAPSED_CLASS = "-rotate-90";
export const TIMELINE_CHEVRON_CLASS = "shrink-0 transition-transform";
export const TIMELINE_COUNT_CLASS = QUESTION_FILTER_COUNT_CLASS;
/** 组头后的细线：占满剩余宽度，卡片在线下（改版 ⑩）。 */
export const TIMELINE_RULE_CLASS = "h-px min-w-4 flex-1 bg-line";
export const TIMELINE_GROUP_BODY_CLASS = "px-1";

/** 镜像单行：与协作对话状态行同款。 */
export const MIRROR_ROW_CLASS = QUESTION_SLAVE_ROW_CLASS;
export const MIRROR_ROW_WRAP_CLASS = "mb-1";
export const MIRROR_ICON_CLASS = "inline-flex shrink-0 text-fg-muted";
export const MIRROR_TEXT_CLASS = "min-w-0 flex-1 truncate text-body text-fg";
export const MIRROR_TITLE_CLASS = "text-fg-muted";
export const MIRROR_TIME_CLASS = "shrink-0 text-micro tabular-nums text-fg-subtle";
export const MIRROR_GONE_CLASS = "px-2 pb-1";

/**
 * 顶部批量条（改版 ③）：在标题栏下、滚动区外，常驻不随列表滚动，对话里弹出的提问卡也挡不到。
 * 没有已填时只留同高的一行提示，第一次填答案时列表不会往下跳。
 */
export const BATCH_BAR_CLASS = "shrink-0 border-b border-line px-3";
export const BATCH_ACTIONS_CLASS = "flex h-10 items-center gap-1.5";
export const BATCH_HINT_CLASS = "min-w-0 flex-1 truncate text-caption text-fg-subtle";
/** 预览在批量条下展开（改版 ⑪）：最高 240px，超出在预览框里滚动。 */
export const BATCH_PREVIEW_CLASS =
  "sd-hover-scroll mb-2 max-h-60 space-y-1.5 overflow-y-auto rounded-lg bg-chat-inset px-3 py-2";
export const BATCH_PREVIEW_CHEVRON_CLASS = "shrink-0 transition-transform";
export const BATCH_PREVIEW_CHEVRON_OPEN_CLASS = "rotate-180";
export const BATCH_PREVIEW_TARGET_CLASS = "text-caption text-fg-muted";
export const BATCH_PREVIEW_BODY_CLASS = "whitespace-pre-wrap break-words text-body text-fg";
export const BATCH_PREVIEW_HANDOFF_CLASS = "text-caption text-fg-subtle";
export const BATCH_FILLED_CLASS = "mr-auto truncate text-caption text-fg-muted";
export const BATCH_SPINNER_CLASS = "animate-spin";

/** 顶部逐条确认导航条。 */
export const NAV_STRIP_CLASS = "relative mx-1 mb-2 rounded-lg bg-chat-status-wait-soft px-3 py-2";
export const NAV_HEAD_CLASS = "flex items-center gap-2";
export const NAV_TITLE_CLASS = "min-w-0 flex-1 truncate text-caption text-chat-status-wait";
export const NAV_POSITION_CLASS = "shrink-0 text-caption tabular-nums text-chat-status-wait";
export const NAV_BODY_CLASS = "mt-1 flex items-center gap-1.5";
export const NAV_CURRENT_CLASS = "min-w-0 flex-1 truncate text-body text-fg";
export const NAV_CURRENT_TITLE_CLASS = "text-fg-muted";
