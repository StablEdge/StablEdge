import type { SettingsTab } from "../../settings/navigation";
import { CHAT_BLOCK_FOOTER_CLASS, CHAT_BLOCK_HEADER_PAD_CLASS } from "../surface/chatSurfaceStyles";

/**
 * 「待你确认」卡（DecisionCard）外壳的尺寸与样式常量。各卡只提供正文和按钮，
 * 卡头、底栏、结局行都从这里取，不在卡片文件里再手写一份。
 */

/** 确认卡等待时长的设置页：等待秒数和逐类「不自动过期」开关都在这一页（统一卡片方案 §7）。 */
export const CARD_TIMEOUT_SETTINGS_TAB: SettingsTab = "agent.safety";

/** 倒计时刷新间隔。 */
export const DEADLINE_TICK_MS = 1000;
export const MS_PER_SECOND = 1000;

/** 鼠标从短标移到浮层要经过箭头间隙，留一点离开延迟免得浮层闪退（与用量环一致）。 */
export const HINT_POPOVER_LEAVE_DELAY_S = 0.2;
/** 悬停浮层的最大宽度，长句在这里换行。 */
export const HINT_POPOVER_CLASS = "flex max-w-64 flex-col gap-1.5 text-caption text-fg-secondary";
export const HINT_POPOVER_LINK_CLASS =
  "self-start text-caption font-medium text-brand hover:underline focus-visible:underline focus-visible:outline-none";

/** 卡头：沿用雾块卡头，标题与摘要同一行。 */
export const DECISION_HEADER_CLASS = `flex min-w-0 items-center gap-2 ${CHAT_BLOCK_HEADER_PAD_CLASS}`;
export const DECISION_SUMMARY_CLASS = "min-w-0 truncate text-caption font-normal text-fg-muted";
/** 摘要做主角的卡（定时任务标题）：标题收成弱化类别词，摘要用正文字号。 */
export const DECISION_KIND_CLASS = "shrink-0 text-caption text-fg-subtle";
export const DECISION_SUMMARY_PROMINENT_CLASS = "min-w-0 truncate text-body font-medium text-fg";
/** 卡头下方的来源行（子代理、办公室成员、会话来源）。 */
export const DECISION_SOURCE_CLASS = "px-4 pb-1 text-micro text-fg-subtle";
/** 底栏：全部卡共用雾块底栏，不再各写一份 `border-t px-4 py-2.5`。 */
export const DECISION_FOOTER_CLASS = CHAT_BLOCK_FOOTER_CLASS;
export const DECISION_FOOTER_HINT_CLASS = "text-micro text-fg-muted";

/** 倒计时短标「58 秒」：可点，点了直达设置。 */
export const DEADLINE_CHIP_CLASS =
  "inline-flex items-center gap-1 rounded-chat-tag px-1 text-micro tabular-nums text-fg-subtle hover:bg-chat-hover hover:text-fg-secondary";

/** 结局行：一行收起，可展开看原内容。 */
export const OUTCOME_ROW_CLASS =
  "flex w-full min-w-0 items-center gap-2 px-4 py-2.5 text-left text-caption";
export const OUTCOME_ICON_SIZE = 12;
