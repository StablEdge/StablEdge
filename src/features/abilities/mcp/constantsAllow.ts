/**
 * 「始终允许」相关的前端常量：确认卡第二步说明、安装卡批准后的「信任并启用」、工具页逐个放行。
 * 注解键与宿主 `src-tauri/src/mcp/catalog.rs` 一致。
 */
import type { McpServerStatus } from "../../../generated/commands";

/** 工具列表 `annotations` 里的 MCP 原始注解键。 */
export const TOOL_HINT_READ_ONLY = "readOnlyHint";
export const TOOL_HINT_DESTRUCTIVE = "destructiveHint";

/**
 * 确认卡「始终允许此服务器全部工具」二次确认的说明。服务器级规则覆盖全部工具（宿主
 * `rules_eval` 硬规则 1），不再按当前工具是否声明只读分两种说法。
 */
export const ALWAYS_SERVER_CONFIRM_KEY = "mcp.approval.alwaysServerConfirm";

/** 安装卡批准后的跟进步骤（设计稿 ② / ③）。 */
export const FOLLOW_UP_PHASE = {
  TRUST: "trust",
  FETCHING: "fetching",
  READY: "ready",
  DISMISSED: "dismissed",
} as const;
export type FollowUpPhase = (typeof FOLLOW_UP_PHASE)[keyof typeof FOLLOW_UP_PHASE];
/** 跟进卡步骤序号（「1 / 2」「2 / 2」）。 */
export const FOLLOW_UP_STEP_TRUST = 1;
export const FOLLOW_UP_STEP_TOOLS = 2;
export const FOLLOW_UP_STEP_TOTAL = 2;
/**
 * 写入后还要先信任 / 打开开关的服务器状态。不含 `needs_auth`：OAuth 登录在详情 › 概览里做，
 * 不走安装跟进卡的「信任」这一步。
 */
export const NEEDS_TRUST_STATUSES: ReadonlySet<McpServerStatus> = new Set<McpServerStatus>([
  "disabled",
  "untrusted",
]);
export const TEST_ID_INSTALL_FOLLOW_UP = "mcp-install-follow-up";
export const TEST_ID_TOOLS_CONNECTING = "mcp-tools-connecting";
export const TEST_ID_ALLOW_PICKER = "mcp-allow-picker";
export const TEST_ID_ALLOW_ROW = "mcp-allow-row";

/** 拿到工具后「选择免确认的工具」的三个选项（设计稿 ③b）；默认每次都问，和现在一致。 */
export const ALLOW_CHOICE = {
  ASK: "ask",
  PICKED: "picked",
  ALL: "all",
} as const;
export type AllowChoice = (typeof ALLOW_CHOICE)[keyof typeof ALLOW_CHOICE];
export const ALLOW_CHOICES: readonly AllowChoice[] = [
  ALLOW_CHOICE.ASK,
  ALLOW_CHOICE.PICKED,
  ALLOW_CHOICE.ALL,
];
/** 勾选表默认显示的行数，其余收在「另外 N 个 · 展开」里。 */
export const ALLOW_PICKER_VISIBLE_ROWS = 6;

/** 工具自报注解归成的标注（勾选表「标注」列、工具页说明）。 */
export const TOOL_HINT_TAG = {
  READ_ONLY: "readOnly",
  ADDITIVE: "additive",
  DESTRUCTIVE: "destructive",
  UNDECLARED: "undeclared",
} as const;
export type ToolHintTag = (typeof TOOL_HINT_TAG)[keyof typeof TOOL_HINT_TAG];

/** 规则列表里的规则类型，与宿主 `RuleKind::Allow.as_str()` 一致。 */
export const RULE_KIND_ALLOW = "allow";
