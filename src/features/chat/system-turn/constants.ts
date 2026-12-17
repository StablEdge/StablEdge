/**
 * 系统轮（提示条 / 吸顶精简条 / 导航来源行）共用的常量。
 */
import { NOTICE_SEGMENT_SEPARATOR } from "../../../shared/ui/noticeStripConstants";
import { CHAT_LEAD_INSET_CLASS } from "../render-window/chatSpacing";

/**
 * 对话定时到点发起的轮次（用户段 `metadata.systemOrigin`）。与 Host `SystemOrigin::ScheduledTask`、
 * sidecar `system_origin` 同值；前端全仓只此一份（吸顶、问题导航、投递器、收件箱都 import 它）。
 * 待宿主 SystemOrigin 补齐后改用生成类型（2026-11-12）；在此之前按字符串字面量声明。
 */
export const SYSTEM_ORIGIN_SCHEDULED_TASK = "scheduled_task";

/** 文案内部的分隔（「子代理 2 · 终端 1」「Q-3 · 标题」），与精简条的段分隔同一个符号。 */
export const PIN_COUNT_SEPARATOR = ` ${NOTICE_SEGMENT_SEPARATOR} `;

/** 多个问题号、子代理名之间的分隔。 */
export const PIN_NAME_JOINER = "、";

/** 展开原文浮层的最大高度（px），超出在浮层内滚动。 */
export const PIN_PANEL_MAX_HEIGHT_PX = 240;

/** 精简条淡入淡出时长（ms）。 */
export const PIN_FADE_MS = 160;

/** 对话消息列表的滚动容器标记：吸顶件据它判断自己是否已滚过吸顶线。 */
export const CHAT_SCROLL_ROOT_ATTR = "data-chat-scroll-root";

/**
 * 吸顶容器（系统轮精简条、用户气泡吸顶共用）：实底、上内边距（轮首留白，见 chatSpacing）与
 * 下方 12px 遮罩。底色用对话区
 * 背景 surface 的实色；原先写的 bg-bg/85 在 Tailwind 里没有对应颜色，不生成样式，
 * 吸顶气泡上下会透出正文（U-06）。
 */
export const PIN_BACKDROP_CLASS = `bg-surface ${CHAT_LEAD_INSET_CLASS} after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-3 after:bg-surface`;
