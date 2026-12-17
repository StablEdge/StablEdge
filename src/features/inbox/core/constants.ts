/**
 * 协作收件箱（inbox）core 常量。来源枚举按《IM-OA 结构方案》§三 L1 会话类型：
 * 0.4.5 只有 share 真正落地，im（私聊 / 群聊）、oa（OA 单）、system（系统作者）先占位。
 * 任何不认识的值一律降级为 unknown，不抛错。
 */

export const SOURCE_KIND = {
  SHARE: "share",
  IM: "im",
  OA: "oa",
  SYSTEM: "system",
  /** 降级值：服务端 / 宿主给了本版本不认识的来源。 */
  UNKNOWN: "unknown",
} as const;

export const SPEAKER_KIND = {
  SELF: "self",
  COLLEAGUE: "colleague",
  AGENT: "agent",
} as const;

/** agent_label 显示上限（与契约 §0 第 14 条服务端截断一致，客户端再兜一次）。 */
export const INBOX_AGENT_LABEL_MAX_CHARS = 50;

/** thread_key = `<source_kind>:<conversation_id>`；conversation_id 自身可以含分隔符。 */
export const INBOX_THREAD_KEY_SEPARATOR = ":";

/**
 * 宿主事件：协作收件箱某个会话有变化，payload `{source_kind, thread_key}`。
 * TODO(2026-11-04 H1)：宿主在 ipc `ui_events` 登记后改为引用 generated 的事件名常量。
 */
export const INBOX_CHANGED_EVENT = "inbox:changed";
