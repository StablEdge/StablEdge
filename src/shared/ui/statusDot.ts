/**
 * 状态圆点的共享样式：StatusTag 和其他只画圆点的地方（如主从对话状态点）共用这一份，
 * 颜色一律来自 `--chat-status-*`。圆点用 `currentColor`，调用方给出对应的文字色。
 */

/** 对话里有状态的对象统一的五档状态。 */
export type StatusTagTone = "run" | "wait" | "ok" | "bad" | "off";

export const STATUS_DOT_BASE_CLASS = "h-1.5 w-1.5 shrink-0 rounded-full";

/** 运行中实心并闪烁（减少动效偏好下不闪）；待确认是空心圆点，与运行中区分；其余实心。 */
export const STATUS_DOT_TONE_CLASS: Readonly<Record<StatusTagTone, string>> = {
  run: "bg-current animate-pulse reduce-motion:animate-none",
  wait: "ring-1 ring-inset ring-current",
  ok: "bg-current",
  bad: "bg-current",
  off: "bg-current",
};

/** 各档的文字色；单独画圆点时用它给 `currentColor` 定色。 */
export const STATUS_TEXT_TONE_CLASS: Readonly<Record<StatusTagTone, string>> = {
  run: "text-chat-status-run",
  wait: "text-chat-status-wait",
  ok: "text-chat-status-ok",
  bad: "text-chat-status-bad",
  off: "text-chat-status-off",
};
