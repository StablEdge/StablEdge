/**
 * 插件发起 Agent Lite（Q459 接口契约 §3.1、§3.2、§4.1）的常量。
 *
 * 错误种类是本模块自己的枚举：bridge 线把它映射成契约 §5 的 `PLUGIN_AGENT_LITE_*` 错误码，
 * 这里不引用尚未生成的协议错误码。
 */

/** `summon` 与各 id 的上限（契约 §3.1、§8）。 */
export const PLUGIN_AGENT_LITE_LIMITS = {
  SUMMON_MAX_ITEMS: 16,
  SKILL_NAME_MAX_CHARS: 128,
  CAPABILITY_TARGET_MAX_CHARS: 256,
  THREAD_TITLE_MAX_CHARS: 80,
  ID_MAX_CHARS: 128,
} as const;

/** `summon.capabilities[].kind` 允许的值（与输入框「/」能力引用同值）。 */
export const PLUGIN_AGENT_LITE_CAPABILITY_KINDS = [
  "plugin",
  "mcp_server",
  "mcp_tool",
  "cli",
] as const;

/** `thread.kind`：新建 / 当前 / 指定。 */
export const PLUGIN_AGENT_LITE_THREAD_KIND = {
  NEW: "new",
  CURRENT: "current",
  ID: "id",
} as const;

/** 等宿主受理（用户段落盘、流已建立）的上限；与来信投递等落盘的超时一致。 */
export const PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS = 90_000;

/** 对话忙时等它空闲的兜底间隔：宿主空闲事件丢了也会按这个间隔重查。 */
export const PLUGIN_AGENT_LITE_IDLE_FALLBACK_MS = 3_000;

/** `delta` 事件的合并间隔（契约 §4.1：合并后按固定间隔推）。 */
export const PLUGIN_AGENT_LITE_DELTA_INTERVAL_MS = 100;

/** 已结束的运行在登记表里最多留多少条（供事件线按 stream 找回 run）。 */
export const PLUGIN_AGENT_LITE_FINISHED_RUN_LIMIT = 200;

/** `agent.lite.run` 事件的 phase（契约 §4.1）。 */
export const PLUGIN_AGENT_LITE_RUN_PHASE = {
  QUEUED: "queued",
  STARTED: "started",
  DELTA: "delta",
  TOOL: "tool",
  WAITING: "waiting",
  COMPLETED: "completed",
  FAILED: "failed",
  STOPPED: "stopped",
  REJECTED: "rejected",
} as const;

/** `tool` 事件的状态、`waiting` 事件的原因（契约 §4.1）。 */
export const PLUGIN_AGENT_LITE_TOOL_STATUS = {
  STARTED: "started",
  FINISHED: "finished",
  FAILED: "failed",
} as const;
export const PLUGIN_AGENT_LITE_WAITING_REASON = {
  APPROVAL: "approval",
  QUESTION: "question",
} as const;

/** 本模块的错误种类；bridge 线映射到契约 §5 的错误码。 */
export const PLUGIN_AGENT_LITE_ERROR_KIND = {
  THREAD_NOT_FOUND: "thread_not_found",
  PROJECT_NOT_FOUND: "project_not_found",
  MODEL_NOT_ALLOWED: "model_not_allowed",
  REJECTED: "rejected",
  UNAVAILABLE: "unavailable",
  INVALID_REQUEST: "invalid_request",
  /** 受理后这一轮出错（契约 §10 第 3 条：不带上游原文与后端错误码）。 */
  RUN_FAILED: "run_failed",
} as const;

/**
 * `REJECTED` / `UNAVAILABLE` 的 `details.reason`：前端自己判出的原因。宿主拒绝时另带
 * `details.hostErrorCode`（宿主错误码原样透传）。
 */
export const PLUGIN_AGENT_LITE_REJECT_REASON = {
  /** 目标对话的默认模型不在授权列表（插件没指定模型）。 */
  MODEL_NOT_AUTHORIZED: "model_not_authorized",
  /** 模型目录还没就绪，判不了授权。 */
  MODEL_CATALOG_UNAVAILABLE: "model_catalog_unavailable",
  /** 发送链路拒绝（模型闸门、宿主命令报错等）。 */
  SEND_REJECTED: "send_rejected",
  /** 等宿主受理超时，且宿主上查不到这一轮的流。 */
  ACCEPT_TIMEOUT: "accept_timeout",
  /** 发起后账号作用域已切换：这一轮属于上一账号。 */
  ACCOUNT_SWITCHED: "account_switched",
} as const;

/** 给插件开发者看的错误说明（经 bridge 原样带出，不是界面文案）。 */
export const PLUGIN_AGENT_LITE_ERROR_MESSAGE = {
  THREAD_NOT_FOUND: "Thread not found",
  PROJECT_NOT_FOUND: "Project not found",
  MODEL_NOT_ALLOWED: "Model is not allowed for this user",
  REJECTED: "Agent Lite run was rejected",
  UNAVAILABLE: "Agent Lite is not available right now",
  INVALID_REQUEST: "Invalid agent.lite request",
  RUN_FAILED: "Agent Lite run failed",
} as const;

/** 新对话登记里「本插件建的对话」的持久化形状版本。 */
export const PLUGIN_AGENT_LITE_THREADS_PERSIST_VERSION = 1;
