// Agent Lite 与账号接口（Q459）的数据类型：参数、返回值、事件载荷。
// API 接口本身在 workspace.ts（手册一致性检查只展开那个文件里的接口）。字段一律 snake_case。

/**
 * @since 0.4.5 `agent.lite.send` 的目标对话；省略等于 `{ kind: "current" }`。
 * - `new`：新建对话，只开标签、不切走用户正在看的对话；省略 `project_id` 即落在全局；`title` ≤ 80 字。
 * - `current`：侧栏面板是面板锚定的对话，整页和窗口是主窗口当前活动对话；没有就按 `new` 处理。
 * - `id`：指定对话，不存在时 `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND`。
 */
export type PluginAgentLiteThreadTarget =
  | { kind: "new"; project_id?: string; title?: string }
  | { kind: "current" }
  | { kind: "id"; thread_id: string };

/** @since 0.4.5 召唤能力的种类。 */
export type PluginAgentLiteCapabilityKind = "plugin" | "mcp_server" | "mcp_tool" | "cli";

/**
 * @since 0.4.5 这一轮点名召唤的 Skill 与能力（各 ≤ 16 项）。点名 Skill 不会让任何工具比没有这个
 * Skill 的普通轮次更容易通过审批；Skill 原本加的限制照旧生效；审批沿用用户自己的设置，插件不能代批。
 */
export interface PluginAgentLiteSummon {
  /** 每项 ≤ 128 字。 */
  skills?: string[];
  /** `target` ≤ 256 字。 */
  capabilities?: Array<{ kind: PluginAgentLiteCapabilityKind; target: string }>;
}

/** @since 0.4.5 `agent.lite.send` 的参数。 */
export interface PluginAgentLiteSendOptions {
  /** 至少 1 字，不设字数上限（受 bridge 单条 1 MiB 约束）。 */
  message: string;
  thread?: PluginAgentLiteThreadTarget;
  /** 只管这一轮；不是用户有权用的模型时 `PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED`。 */
  model_key?: string;
  summon?: PluginAgentLiteSummon;
  /** 同 `agent.trigger`：SDK 先在本地截图再上传；需要 `agent.capture`，窗口里不可用。 */
  capture_provider_id?: string;
}

/**
 * @since 0.4.5 `queued=false`：宿主已受理（用户段已落盘、流已建立）；
 * `queued=true`：目标对话正在跑，这条已排队，结果走 `agent.lite.run` 事件。
 */
export interface PluginAgentLiteSendResult {
  run_id: string;
  thread_id: string;
  queued: boolean;
}

/** @since 0.4.5 本插件建的对话。时间是毫秒时间戳；全局对话 `project_id` 为 null。 */
export interface PluginAgentLiteThread {
  thread_id: string;
  title: string;
  project_id: string | null;
  updated_at: number;
  running: boolean;
}

/** @since 0.4.5 `agent.lite.threads.get` 的分页选项。 */
export interface PluginAgentLiteMessagesOptions {
  /** 1–200。 */
  limit?: number;
  /** 上一页最早一条消息的 `id`。 */
  before?: string;
}

/** @since 0.4.5 只有文本，不含工具参数和结果。`created_at` 是毫秒时间戳。 */
export interface PluginAgentLiteMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  created_at: number;
}

/** @since 0.4.5 */
export interface PluginAgentLiteMessagePage {
  messages: PluginAgentLiteMessage[];
  has_more: boolean;
}

/** @since 0.4.5 用户有权用的模型。 */
export interface PluginAgentLiteModel {
  model_key: string;
  name: string;
  is_default: boolean;
}

/** @since 0.4.5 用户的项目；全局不单列。 */
export interface PluginAgentLiteProject {
  project_id: string;
  name: string;
}

/** @since 0.4.5 工具调用状态，不给参数和结果。 */
export type PluginAgentLiteToolStatus = "started" | "finished" | "failed";

/** @since 0.4.5 等用户处理的原因；插件不能批、不能答。 */
export type PluginAgentLiteWaitingReason = "approval" | "question";

/** @since 0.4.5 `agent.lite.run` 各阶段的公共字段。 */
export interface PluginAgentLiteRunBase {
  run_id: string;
  thread_id: string;
}

/**
 * @since 0.4.5 `delta` 是上次以来新增的回复文本（宿主合并后按固定间隔推）；
 * `completed` 带本轮完整回复文本，取不到用量就不带 `usage`。
 */
export type PluginAgentLiteRunPhase =
  | { phase: "queued" }
  | { phase: "started" }
  | { phase: "delta"; text: string }
  | { phase: "tool"; tool_name: string; status: PluginAgentLiteToolStatus }
  | { phase: "waiting"; reason: PluginAgentLiteWaitingReason }
  | { phase: "completed"; text: string; usage?: { total_tokens: number } }
  | { phase: "failed"; code: string; message: string }
  | { phase: "stopped" }
  | { phase: "rejected"; code: string; message: string };

/** @since 0.4.5 `agent.lite.run` 事件载荷：只发给发起这一轮的那个界面实例，实例已关就丢弃。 */
export type PluginAgentLiteRunEvent = PluginAgentLiteRunBase & PluginAgentLiteRunPhase;

/** @since 0.4.5 `account.changed` 事件载荷：额度数据刷新后推，插件自己再取。 */
export type PluginAccountChangedEvent = Record<string, never>;

/** @since 0.4.5 经 `events.on(name, listener)` 订阅的事件名与载荷。 */
export interface PluginAgentLiteEventMap {
  "agent.lite.run": PluginAgentLiteRunEvent;
  "account.changed": PluginAccountChangedEvent;
}

/**
 * @since 0.4.5 账号接口统一形状：`status="unavailable"`（没后端、没登录、还没取到）时
 * 除 `status` 外全部为 null。金额是十进制字符串（保留后端精度），不要转浮点。
 */
export type PluginAccountResult<T> = PluginAccountAvailable<T> | PluginAccountUnavailable<T>;

/** @since 0.4.5 */
export type PluginAccountAvailable<T> = { status: "ok" } & T;

/** @since 0.4.5 */
export type PluginAccountUnavailable<T> = { status: "unavailable" } & { [K in keyof T]: null };

/** @since 0.4.5 `period` 形如 `2026-11`；`unit` 固定 `CNY`。 */
export interface PluginAccountPeriod {
  period: string;
  unit: "CNY";
}

/**
 * @since 0.4.5 `account.balance.get`。`remaining` 可为负；`unlimited` 为 true 时不要依赖
 * `budget` 和 `remaining`，可能是 null。
 */
export interface PluginAccountBalanceData extends PluginAccountPeriod {
  unlimited: boolean;
  budget: string | null;
  used: string;
  remaining: string | null;
  block_reason: string | null;
}

/** @since 0.4.5 */
export type PluginAccountBalance = PluginAccountResult<PluginAccountBalanceData>;

/** @since 0.4.5 `account.usage.by_model` 的一项。 */
export interface PluginAccountModelUsage {
  model_key: string;
  model_name: string;
  amount: string;
  total_tokens: number;
}

/** @since 0.4.5 `account.usage.by_model`：本月各模型用量。 */
export interface PluginAccountUsageByModelData extends PluginAccountPeriod {
  items: PluginAccountModelUsage[];
}

/** @since 0.4.5 */
export type PluginAccountUsageByModel = PluginAccountResult<PluginAccountUsageByModelData>;

/** @since 0.4.5 `account.usage.get`：本月总用量；`total_tokens` 是分模型明细的合计。 */
export interface PluginAccountUsageData extends PluginAccountPeriod {
  used: string;
  total_tokens: number;
}

/** @since 0.4.5 */
export type PluginAccountUsage = PluginAccountResult<PluginAccountUsageData>;
