/**
 * 插件 bridge 上 Agent 方法（Q459 接口契约 §1–§5、§10）的常量。侧栏面板、整页直接用；
 * 独立窗口经宿主中继到主窗口后用同一份。
 */
import { PLUGIN_PERMISSION_AGENT_LITE } from "../../../entities/knowledge-plugin/constants";
import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";

const METHOD = PLUGIN_WORKSPACE_METHOD;

/** 本模块判断的三项 Agent 权限（契约 §1、§3.1）。 */
export const AGENT_CAPABILITY = {
  LITE: PLUGIN_PERMISSION_AGENT_LITE,
  TRIGGER: "agent.trigger",
  CAPTURE: "agent.capture",
} as const;

/** `agent.*` 权限的公共前缀：整页、窗口下发授权清单时按它筛。 */
export const AGENT_CAPABILITY_PREFIX = "agent.";

/** 整页、窗口里放开的 Agent 权限；其余 `agent.*` 在这两种界面照旧拒绝（契约 §1、§10 第 10 条）。 */
export const AGENT_SEND_CAPABILITIES: ReadonlySet<string> = new Set<string>([
  AGENT_CAPABILITY.LITE,
  AGENT_CAPABILITY.TRIGGER,
]);

/** 由 {@link AGENT_CAPABILITY.LITE} 管的方法（契约 §3.1–§3.5）。 */
export const AGENT_LITE_METHODS: ReadonlySet<string> = new Set<string>([
  METHOD.AGENT_LITE_SEND,
  METHOD.AGENT_LITE_STOP,
  METHOD.AGENT_LITE_THREADS_LIST,
  METHOD.AGENT_LITE_THREADS_GET,
  METHOD.AGENT_LITE_MODELS_LIST,
  METHOD.AGENT_LITE_PROJECTS_LIST,
  METHOD.AGENT_LITE_REVEAL,
]);

/** `agent.lite.threads.get` 的 `limit`：省略时的取值与上限（契约 §3.3、§10 第 6 条）。 */
export const AGENT_LITE_THREADS_GET_LIMIT = {
  DEFAULT: 50,
  MAX: 200,
} as const;

/** `threads.get` 读库时一次取几倍的渲染页（少几次 IPC；仍受每页的字节软上限约束）。 */
export const AGENT_LITE_HISTORY_PAGE_SCALE = 4;

/** 对话段 metadata 里的两个键：隐藏段、系统来源（值与写入方一致，见 `stores/renderTurns`）。 */
export const AGENT_LITE_SEGMENT_META = {
  HIDDEN: "hidden",
  SYSTEM_ORIGIN: "systemOrigin",
} as const;

/** `threads.get` 返回的 `role`（契约 §3.3）。 */
export const AGENT_LITE_MESSAGE_ROLE = {
  USER: "user",
  ASSISTANT: "assistant",
} as const;

/** 查询类方法报参数错时写进 `details.field` 的字段名（与契约字段名一致）。 */
export const AGENT_LITE_PARAM_FIELD = {
  THREAD_ID: "thread_id",
  LIMIT: "limit",
  BEFORE: "before",
  SUMMON: "summon",
} as const;

/**
 * 方法报错 `details` 里三个字段的取值形状（契约 §10 第 5 条）：代码式短字符串。
 * 字段路径形如 `summon.skills[3]`，所以放行点号和方括号；不是这种形状的值丢弃。
 */
export const AGENT_LITE_DETAIL_CODE_PATTERN = /^[A-Za-z0-9_.[\]-]{1,128}$/;

/** `failed` 事件固定的英文说明（契约 §10 第 3 条：不带上游原文和后端错误码）。 */
export const AGENT_LITE_RUN_FAILED_MESSAGE = "Agent Lite run failed";

/** 参数不合法时给插件开发者看的说明（具体字段在 `details.field`）。 */
export const AGENT_LITE_INVALID_PARAM_MESSAGE = "Invalid agent.lite request";

/** `agent.trigger` 受理后派发的窗口事件：应用切到对话页（契约 §10 第 2 条，保留现状）。 */
export const PLUGIN_AGENT_TRIGGERED_DOM_EVENT = "stabledge:plugin-agent-triggered";

/** 日志前缀。 */
export const AGENT_BRIDGE_LOG_TAG = "[plugin-agent-bridge]";
