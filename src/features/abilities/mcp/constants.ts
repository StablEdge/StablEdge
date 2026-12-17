/**
 * 本地 MCP 前端常量（能力中心 › MCP 与对话内确认卡 / 工具卡）。
 *
 * 跨进程契约的取值与宿主 `src-tauri/src/mcp/constants_*.rs`、sidecar
 * `python/app/mcp/constants.py` 一致；改动时三端同步。
 */
import { CATALOG_CARD_CELL_CLASS } from "../../../components/Skills/catalogCardStyles";
import type { StatusTagTone } from "../../../shared/ui/StatusTag";
import type { McpServerStatus } from "../../../generated/commands";
import { REMOTE_DANGER_KINDS } from "./constantsRemote";

// ---- 工具命名（§12.2） ----
export const MCP_TOOL_PREFIX = "mcp__";
export const MCP_NAME_SEPARATOR = "__";
/** sidecar 给工具结果加的不可信外部内容包装标签。 */
export const MCP_RESULT_TAG = "mcp-result";

// ---- 确认卡（§10.5，经审批协议的 edits 回传） ----
export const APPROVAL_KIND_MCP_TOOL = "mcp_tool";
export const EDIT_KEY_DECISION = "mcp_decision";
export const EDIT_KEY_NOTE = "mcp_note";
export const APPROVAL_NOTE_MAX_CHARS = 500;
export const DECISION = {
  ONCE: "once",
  THREAD: "thread",
  ALWAYS_TOOL: "always_tool",
  ALWAYS_SERVER: "always_server",
  DENY: "deny",
} as const;
export type McpDecision = (typeof DECISION)[keyof typeof DECISION];
/** 卡片上的展示顺序；只显示宿主 `choices` 里给出的。 */
export const DECISION_ORDER: readonly McpDecision[] = [
  DECISION.ONCE,
  DECISION.THREAD,
  DECISION.ALWAYS_TOOL,
  DECISION.ALWAYS_SERVER,
  DECISION.DENY,
];
export const ANNOTATIONS_SOURCE_SERVER = "server_reported";
/** 确认卡注解键（sidecar 已把 MCP 的 readOnlyHint 等换成这些名字）。 */
export const APPROVAL_ANNOTATION_KEYS = ["read_only", "destructive", "idempotent", "open_world"];
/** 确认卡上的工具定义变化 `changed_diff: {previous, current}`（sidecar `CHANGED_DIFF_*`）。 */
export const CHANGED_DIFF_KEY = "changed_diff";
export const CHANGED_DIFF_PREVIOUS = "previous";
export const CHANGED_DIFF_CURRENT = "current";

// ---- 工具定义里的 MCP 原始注解键 → 契约名 ----
export const TOOL_ANNOTATION_HINTS: Readonly<Record<string, string>> = {
  readOnlyHint: "read_only",
  destructiveHint: "destructive",
  idempotentHint: "idempotent",
  openWorldHint: "open_world",
};

// ---- 服务器状态 ----
export const STATUS_TONE: Readonly<Record<McpServerStatus, StatusTagTone>> = {
  disabled: "off",
  untrusted: "wait",
  policy_blocked: "bad",
  config_invalid: "bad",
  idle: "off",
  starting: "run",
  ready: "ok",
  backoff: "run",
  faulted: "bad",
  needs_auth: "wait",
};
export const STATUS_UNTRUSTED: McpServerStatus = "untrusted";
/** 声明了 OAuth 的远程服务器需要（重新）登录：等用户在详情 › 概览里点「登录 / 重新授权」。 */
export const STATUS_NEEDS_AUTH: McpServerStatus = "needs_auth";
/**
 * 宿主已过启用 / 策略 / 配置 / 信任四道关、只剩运行时状态的那几种（见 `mcpAvailability.ts`）。
 * 不含 `needs_auth`：没登录时宿主直接拒绝调用（不联网），对话里的模型用不上它的工具。
 */
export const MCP_AVAILABLE_STATUSES: ReadonlySet<McpServerStatus> = new Set<McpServerStatus>([
  "idle",
  "starting",
  "ready",
  "backoff",
  "faulted",
]);

// ---- 作用域分组（§13.1：组织提供 / 当前项目 / 我的） ----
export const SCOPE_MANAGED = "managed";
export const SCOPE_PROJECT_LOCAL = "project_local";
export const SCOPE_ACCOUNT = "account";
export const SCOPE_GROUP_ORDER = [SCOPE_MANAGED, SCOPE_PROJECT_LOCAL, SCOPE_ACCOUNT] as const;

// ---- 配置取值 ----
export const TRANSPORT_STDIO = "stdio";
export const TRANSPORT_HTTP = "http";
/** 旧 HTTP+SSE（协议 2024-11-05）；与 `http` 是不同传输，进启动指纹。 */
export const TRANSPORT_SSE = "sse";
export const APPROVAL_MODE_ALWAYS = "always";
export const APPROVAL_MODES = [APPROVAL_MODE_ALWAYS, "writes", "allowlist"] as const;
/** `writes` 审批方式只有开了「信任只读标注」才生效。 */
export const APPROVAL_MODE_WRITES = "writes";

// ---- 工具状态 ----
export const TOOL_STATE_NEW = "new";
export const TOOL_STATE_CHANGED = "changed";
export const TOOL_STATE_REMOVED = "removed";
export const TOOL_DIFF_FIELDS = [
  "title",
  "description",
  "input_schema",
  "output_schema",
  "annotations",
] as const;

// ---- 确认卡警示与危险模式（固定 i18n 键，不拼接服务器内容） ----
export const TRUST_WARNING_KEYS: Readonly<Record<string, string>> = {
  "mcp.trust.warning.local": "mcp.trust.warning.local",
  "mcp.trust.warning.remote": "mcp.trust.warning.remote",
};
export const TRUST_WARNING_FALLBACK_KEY = "mcp.trust.warning.local";
export const DANGER_KINDS = [
  "powershell_encoded",
  "invoke_expression",
  "invoke_webrequest",
  "recursive_delete",
  "registry_write",
  "elevation",
  "pipe_download_exec",
  "temp_or_download_executable",
  "npx_unpinned",
  ...REMOTE_DANGER_KINDS,
] as const;

// 错误码（§14.1）在 ./constantsErrors.ts。

// ---- 界面 ----
/** UI 偏好键：首次进入 MCP 页的安全提示已读（"1"）。 */
export const PREF_KEY_MCP_SAFETY_SEEN = "abilities.mcp.safetyNoticeSeen";
export const PREF_VALUE_SEEN = "1";
export const MCP_ICON_SIZE = 14;
export const MCP_EMPTY_ICON_SIZE = 40;
export const MCP_TOOL_CARD_ICON_SIZE = 12;
export const IMPORT_JSON_ROOT_KEY = "mcpServers";
/** 添加弹窗的入口：粘贴 JSON / 安装链接，或表单。多数 MCP 走 JSON 快捷配置，默认先显示它。 */
export type McpAddMode = "json" | "form";
export const MCP_ADD_DEFAULT_MODE: McpAddMode = "json";
/** 详情弹窗的标签页。 */
export const DETAIL_TABS = ["overview", "tools", "secrets", "logs"] as const;
export type McpDetailTab = (typeof DETAIL_TABS)[number];
export const DETAIL_TAB_OVERVIEW: McpDetailTab = "overview";
export const DETAIL_TAB_LOGS: McpDetailTab = "logs";
/** 服务器卡片「更多」菜单项 id。 */
export const MCP_CARD_MENU = {
  EDIT: "edit",
  RESTART: "restart",
  LOGS: "logs",
  DELETE: "delete",
} as const;
/** 卡片包一层 grid：同排卡片等高，且不超出所在的网格列（见 `CATALOG_CARD_CELL_CLASS`）。 */
export const MCP_CARD_WRAPPER_CLASS = CATALOG_CARD_CELL_CLASS;
