/**
 * 输入框「/」能力引用（插件 / MCP 服务 / MCP 工具 / CLI）的常量。
 *
 * 种类 wire 值与宿主 `CapabilityRefKind`、sidecar `capability_contracts.CAPABILITY_KIND_*` 一致；
 * marker 前缀只在消息文本里出现，和既有 `<conversation:...>` 等引用同族。
 */
import type { CapabilityKind, UiChatMode } from "../../../../entities/chat";
import type { PluginActivationMode } from "../../../plugin-workspace/pluginActivationStore";

export const CAPABILITY_KIND = {
  PLUGIN: "plugin",
  MCP_SERVER: "mcp_server",
  MCP_TOOL: "mcp_tool",
  CLI: "cli",
} as const satisfies Record<string, CapabilityKind>;

/** 菜单分组与发送去重的种类顺序。 */
export const CAPABILITY_KINDS: readonly CapabilityKind[] = [
  CAPABILITY_KIND.PLUGIN,
  CAPABILITY_KIND.MCP_SERVER,
  CAPABILITY_KIND.MCP_TOOL,
  CAPABILITY_KIND.CLI,
];

/** 种类 → marker 前缀（不含冒号）：`<plugin:[...]>` / `<mcp:[...]>` / `<mcp-tool:[...]>` / `<cli:[...]>`。 */
export const CAPABILITY_MARKER_TAG: Record<CapabilityKind, string> = {
  plugin: "plugin",
  mcp_server: "mcp",
  mcp_tool: "mcp-tool",
  cli: "cli",
};

/** marker 前缀 → 种类。 */
export const CAPABILITY_KIND_BY_MARKER_TAG: Readonly<Record<string, CapabilityKind>> =
  Object.fromEntries(
    Object.entries(CAPABILITY_MARKER_TAG).map(([kind, tag]) => [tag, kind as CapabilityKind]),
  );

/** 正则里的前缀分支：`mcp-tool` 必须排在 `mcp` 前面，否则会先命中短前缀。 */
export const CAPABILITY_MARKER_TAG_SOURCE = "plugin|mcp-tool|mcp|cli";
/** 拆分消息文本用的 marker 正则源（不带捕获组，调用方自己包）。 */
export const CAPABILITY_MARKER_SPLIT_SOURCE = `<(?:${CAPABILITY_MARKER_TAG_SOURCE}):[^>]+>`;
/** 单个 marker 的判定正则。 */
export const CAPABILITY_MARKER_RE = new RegExp(`^${CAPABILITY_MARKER_SPLIT_SOURCE}$`);

/** chip 上承载 `{kind,title,target}` JSON 的属性。 */
export const CAPABILITY_REF_DATA_ATTR = "data-cap-ref";
/** 用户片段 metadata 里记下发送时 chip 的键（回填时只还原这里列过的 marker）。 */
export const META_EXPLICIT_CAPABILITIES = "explicitCapabilities";
/** `capabilityKey` 里种类与 target 的分隔符。 */
export const CAPABILITY_KEY_SEPARATOR = ":";

/** 插件记录里表示已启用的状态值（`PluginRecord.status`）。 */
export const PLUGIN_STATUS_ENABLED = "enabled";
/** 宿主启用流程进行中（`plugin/enable_flow.rs`）：置灰、不给去处理。 */
export const PLUGIN_STATUS_ENABLING = "enabling";
/** 启用或运行时失败（`plugin/manager.rs` / `runtime_io.rs`）。 */
export const PLUGIN_STATUS_FAILED = "failed";
/** 插件接入方式里的「常驻」（`PluginActivationMode`）：每轮都签发，菜单里视为已点亮。 */
export const PLUGIN_MODE_RESIDENT: PluginActivationMode = "resident";

/** 不可用原因（菜单置灰并提示；i18n 键 `composer.capMenu.reason.<code>`）。 */
export const CAPABILITY_REASON = {
  PLUGIN_DISABLED: "plugin_disabled",
  PLUGIN_ENABLING: "plugin_enabling",
  PLUGIN_FAILED: "plugin_failed",
  MCP_DISABLED: "mcp_disabled",
  MCP_UNTRUSTED: "mcp_untrusted",
  MCP_POLICY_BLOCKED: "mcp_policy_blocked",
  MCP_CONFIG_INVALID: "mcp_config_invalid",
  MCP_NO_TOOLS: "mcp_no_tools",
  TOOL_DISABLED: "tool_disabled",
  TOOL_PENDING_REVIEW: "tool_pending_review",
  CLI_NOT_FOUND: "cli_not_found",
  CLI_ERROR: "cli_error",
  CLI_DISABLED: "cli_disabled",
  MODE_BLOCKED: "mode_blocked",
  /** 包裹指向的能力在本机已经找不到（被卸载 / 删除）；只在包裹与悬停卡上出现。 */
  REMOVED: "removed",
} as const;
export type CapabilityReason = (typeof CAPABILITY_REASON)[keyof typeof CAPABILITY_REASON];

/** 可选但需提示的状态（i18n 键 `composer.capMenu.notice.<code>`）。 */
export const CAPABILITY_NOTICE = {
  MCP_FAULTED: "mcp_faulted",
  MCP_BACKOFF: "mcp_backoff",
  CLI_ON_DEMAND: "cli_on_demand",
} as const;
export type CapabilityNotice = (typeof CAPABILITY_NOTICE)[keyof typeof CAPABILITY_NOTICE];

/** i18n 键前缀（chat 命名空间）。 */
export const CAPABILITY_I18N_PREFIX = "composer.capMenu.";
export const CAPABILITY_I18N_REASON = `${CAPABILITY_I18N_PREFIX}reason.`;
export const CAPABILITY_I18N_NOTICE = `${CAPABILITY_I18N_PREFIX}notice.`;
/** 「去处理」链接文案（`composer.capMenu.fix.<code>`）。 */
export const CAPABILITY_I18N_FIX = `${CAPABILITY_I18N_PREFIX}fix.`;

/**
 * 不可用原因 → 「去处理」文案代号（照稿 4.5）：启用 / 信任 / 重新检测 / 打开工具，其余统称处理。
 * 模式拦截的去处理是切到 Agent；已移除、插件正在启用的没有去处理（选中也不做事）。
 */
export const CAPABILITY_FIX_CODE: Readonly<Record<CapabilityReason, string | null>> = {
  plugin_disabled: "enable",
  plugin_enabling: null,
  plugin_failed: "handle",
  mcp_disabled: "enable",
  mcp_untrusted: "trust",
  mcp_policy_blocked: "handle",
  mcp_config_invalid: "handle",
  mcp_no_tools: "handle",
  tool_disabled: "openTool",
  tool_pending_review: "openTool",
  cli_not_found: "recheck",
  cli_error: "recheck",
  cli_disabled: "enable",
  mode_blocked: "switchAgent",
  removed: null,
};
/** 有提醒（故障 / 重连中）时的去处理：看日志。 */
export const CAPABILITY_FIX_NOTICE_CODE = "logs";
/** MCP / CLI 整组被模式拦下时的分组提示。 */
export const CAPABILITY_I18N_MODE_BLOCKED = `${CAPABILITY_I18N_PREFIX}modeBlocked`;

/**
 * 允许本地 MCP / CLI 的输入框档位（与 sidecar `agent_tools_hidden_for_mode` 对齐：Agent Lite /
 * Complex，且不是团队对话）。Chat、Plan、Task Builder、专注都不给本地能力。
 */
export const CAPABILITY_LOCAL_TOOL_MODES: ReadonlySet<UiChatMode> = new Set<UiChatMode>([
  "agent",
  "complex",
]);

/** 不展开服务器时，过滤词至少这么长才按工具名去懒加载各服务器的工具。 */
export const CAPABILITY_TOOL_QUERY_MIN_CHARS = 2;
/** 过滤词里的种类前缀：`mcp:xxx` 只看 MCP 服务，依此类推。 */
export const CAPABILITY_QUERY_KIND_PREFIX: Readonly<Record<string, CapabilityKind>> = {
  plugin: CAPABILITY_KIND.PLUGIN,
  mcp: CAPABILITY_KIND.MCP_SERVER,
  tool: CAPABILITY_KIND.MCP_TOOL,
  cli: CAPABILITY_KIND.CLI,
};
