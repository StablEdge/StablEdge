import type { SystemOrigin } from "../../generated/commands";

/** 来信轮的用户段来源标记；与 Host / sidecar 的 `peer_message` 一致。 */
export const SYSTEM_ORIGIN_PEER_MESSAGE: SystemOrigin = "peer_message";

/**
 * 等来信轮送达确认的上限；须短于 Host 的认领租约，释放才赶在租约自动过期之前。到点时若 Host
 * 活动流表里本轮流还在跑，按已送达结算（只是确认没赶上），否则释放认领。
 */
export const PEER_SAVE_TIMEOUT_MS = 90_000;
/** 结算遇到瞬时错误（`retryable`）时的重试次数与间隔；仍失败就等租约过期，消息可能再投一次。 */
export const PEER_SETTLE_RETRIES = 1;
export const PEER_SETTLE_RETRY_MS = 1_000;
/** 对话正忙时下一次查看的间隔；忙转闲时也会被立即唤起。 */
export const PEER_BUSY_RETRY_MS = 1_500;
/**
 * Host 上该对话仍有活动流（前端已空闲、Host 还在收尾，或发送撞上 `AGENT_THREAD_STREAM_ACTIVE`）
 * 时的兜底间隔；收到 `agent_thread_idle` 会立即重投，这里只是事件丢了时的轮询。不计入连续失败、
 * 不限次数（来信与问题回传共用）。
 */
export const PEER_STREAM_ACTIVE_RETRY_MS = 3_000;
/** 连续出错上限：超过就停，等下一次事件或忙转闲再来。 */
export const PEER_MAX_CONSECUTIVE_ERRORS = 3;
export const PEER_ERROR_RETRY_MS = 3_000;

/**
 * 宿主保留的发件方 id：不是任何对话，只用来标明系统通知的来源，界面上换成固定名字、不可点。
 * 值与 Rust `issues/intake/agent_constants.rs::AGENT_NOTICE_FROM_THREAD` 一致（Q98 待接入拒绝通知）。
 */
export const PEER_RESERVED_SENDER_ISSUE_INTAKE = "stabledge:issue-intake";
/** 保留发件方 → 显示名的 i18n key（namespace `chat`）。 */
export const PEER_RESERVED_SENDER_LABEL_KEY: Readonly<Record<string, string>> = {
  [PEER_RESERVED_SENDER_ISSUE_INTAKE]: "peer.sender.issueIntake",
};

/** 一次认领多条来信时，用户段展示正文的分隔。 */
export const PEER_BODY_SEPARATOR = "\n\n---\n\n";

/** `conversation` 工具里的跨对话动作。 */
export const PEER_TOOL_ACTION = {
  SEND: "send",
  REPLY: "reply",
  CREATE: "create",
} as const;
export type PeerToolAction = (typeof PEER_TOOL_ACTION)[keyof typeof PEER_TOOL_ACTION];

/** send / reply 的投递方式（入参与回执的 `delivery`）；与 Host `peer::types::delivery` 一致。 */
export const PEER_DELIVERY = {
  QUEUE: "queue",
  STEER: "steer",
} as const;
/** 卡片上的插话结果：插进了运行中的轮 / 请求了插话但回落为排队（回执带 `steer_fallback`）。 */
export const PEER_STEER_RESULT = {
  STEERED: "steered",
  QUEUED: "queued",
} as const;
export type PeerSteerResult = (typeof PEER_STEER_RESULT)[keyof typeof PEER_STEER_RESULT];

/** 已有专门文案的工具错误码；其余落到通用失败文案。 */
export const PEER_TOOL_ERROR_CODES = [
  "PEER_THREAD_NOT_FOUND",
  "THREAD_ID_AMBIGUOUS",
  "PEER_SELF_TARGET",
  "PEER_MESSAGE_NOT_FOUND",
  "PEER_REPLY_NOT_RECIPIENT",
  "PEER_ALREADY_REPLIED",
  "PEER_HOP_LIMIT",
  "PEER_RATE_LIMITED",
  "PEER_BODY_INVALID",
  "PEER_STORE_FAILED",
  "PEER_SCOPE_DENIED",
  "PEER_SUBAGENT_FORBIDDEN",
  "PEER_ARGUMENT_INVALID",
  "PEER_GATEWAY_FAILED",
  "PEER_TITLE_INVALID",
  "PEER_WORKSPACE_NOT_FOUND",
  "PEER_WORKSPACE_AMBIGUOUS",
  "PEER_MODEL_NOT_FOUND",
  "PEER_MODEL_AMBIGUOUS",
  "PEER_MODEL_KEY_INVALID",
  "conversation_create_declined",
  "conversation_create_timeout",
  "conversation_create_unattended",
] as const;
export type PeerToolErrorCode = (typeof PEER_TOOL_ERROR_CODES)[number];
