//! 审批规则、审计来源、策略规则类型与连接事件的字符串常量（§10.5、§10.6、§13.2、§14.3）。

/// `mcp_approval_rule.kind`。
pub const RULE_KIND_ALLOW: &str = "allow";
pub const RULE_KIND_DENY: &str = "deny";
pub const RULE_KIND_ASK: &str = "ask";

/// 审计 `approval` 列：放行 / 拒绝 / 未执行。
pub const AUDIT_APPROVED: &str = "approved";
pub const AUDIT_DENIED: &str = "denied";
pub const AUDIT_BLOCKED: &str = "blocked";

/// 审计 `approval_source` 列。
pub const SOURCE_USER_ONCE: &str = "user_once";
pub const SOURCE_USER_THREAD: &str = "user_thread";
pub const SOURCE_USER_ALWAYS: &str = "user_always";
pub const SOURCE_USER_DENY: &str = "user_deny";
pub const SOURCE_RULE: &str = "rule";
/// 服务器级「始终允许此服务器全部工具」放行（界面称「按服务器放行」）；调用结果带 `server_rule_allowed`。
pub const SOURCE_SERVER_RULE: &str = "server_rule";
pub const SOURCE_THREAD_ALLOWANCE: &str = "thread_allowance";
pub const SOURCE_READ_ONLY_HINT: &str = "read_only_hint";
/// 无人值守白名单；后缀记 sidecar 自报的 `allowlist_match`（只作审计，不参与判定）。
pub const SOURCE_UNATTENDED: &str = "unattended_allowlist";
pub const SOURCE_POLICY: &str = "policy";
pub const SOURCE_DENY_RULE: &str = "deny_rule";
/// 对话安全档为「不进行安全确认」时自动放行（不弹卡）；调用结果带 `safety_auto_allowed`。
pub const SOURCE_SAFETY_OFF: &str = "safety_off";
/// 安全档关仍弹卡时卡片上的原因（`ApprovalCard::ask_reason`）：企业策略 ask / 用户自己的 ask 规则。
pub const ASK_REASON_POLICY: &str = "policy_ask";
pub const ASK_REASON_USER_RULE: &str = "user_ask_rule";
/// 服务器声明此工具每次都要用户确认（`requiresUserInteraction`，硬规则 2），安全档关也照问。
pub const ASK_REASON_SERVER_REQUIRES: &str = "server_requires";

/// 工具审批状态（`McpToolView::approval_state`）。
pub const TOOL_APPROVAL_ASK: &str = "ask";
pub const TOOL_APPROVAL_ALWAYS: &str = "always";
pub const TOOL_APPROVAL_PAUSED: &str = "paused";
pub const TOOL_APPROVAL_BLOCKED: &str = "blocked";

/// 企业策略 `toolRules` 取值。
pub const POLICY_TOOL_ALLOW: &str = "allow";
pub const POLICY_TOOL_ASK: &str = "ask";
pub const POLICY_TOOL_BLOCKED: &str = "blocked";

/// 被策略拦截时报给界面的规则类型（`McpServerSummary::policy_rule`）。
pub const POLICY_RULE_DISABLED: &str = "disabled";
pub const POLICY_RULE_USER_SERVERS: &str = "user_servers";
pub const POLICY_RULE_TIER: &str = "tier";
pub const POLICY_RULE_REMOTE: &str = "remote";
pub const POLICY_RULE_DENY: &str = "deny";
pub const POLICY_RULE_ALLOW: &str = "allow";
/// `mcp_policy_cache` 中本地 MCP 策略的行 id。
pub const POLICY_CACHE_ID: &str = "mcp";
/// 策略里的通配符。
pub const POLICY_WILDCARD: char = '*';

/// 连接事件类型（日志页）。
pub const LOG_EVENT_STARTED: &str = "started";
pub const LOG_EVENT_STOPPED: &str = "stopped";
pub const LOG_EVENT_FAILED: &str = "failed";
pub const LOG_EVENT_CATALOG: &str = "catalog";
pub const LOG_EVENT_SERVER_LOG: &str = "server_log";
/// 传输层事件（如本次连接自动回退到旧 HTTP+SSE）。
pub const LOG_EVENT_TRANSPORT: &str = "transport";

/// 确认卡固定警示文案的 i18n 键（§10.2，不接受服务器内容插值）。
pub const TRUST_WARNING_KEY_LOCAL: &str = "mcp.trust.warning.local";
/// open_world 工具的去向说明：stdio 服务器的外部访问由服务器自行决定，宿主无法列出。
pub const DESTINATION_SERVER_DECIDED: &str = "external services chosen by the MCP server";
/// 导出诊断时替换敏感值的占位。
pub const REDACTED_PLACEHOLDER: &str = "<redacted>";
