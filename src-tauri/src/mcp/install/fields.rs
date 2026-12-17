//! Agent 安装路径（`mcp_install`）专有的字段收口：审批卡（[`super::dto::PreviewServer`]）只展示
//! 名字、命令、参数、env 变量名与风险码，卡上看不到的、会影响启动或审批 / 信任的字段一律不接受
//! Agent 设定。用户手工导入、能力页编辑不经过这里，照常保留这些字段。

use super::super::codes::{McpError, McpResult, LOCAL_MCP_INSTALL_FIELD_FORBIDDEN};
use super::super::types::McpServerDraft;
use serde_json::{Map, Value};

/// 带了（非空）就整体拒绝预览的字段：
/// - `cwd` 决定服务器的启动目录；审批卡不展示它，用户无从核对，不能由 Agent 设定
///   （今晚不扩前端卡片字段，所以直接拒收，而不是上卡展示）；
/// - `envFile` 会让宿主启动时读取任意路径的文件并注入环境变量（`client/launch.rs`），同理拒收。
///
/// 两者都要用户在「能力中心 › MCP」里手工配置。
pub const FORBIDDEN_FIELDS: &[&str] = &["cwd", "envFile"];

/// `stabledge` 子对象里会被剥掉、恢复默认值的字段。
pub const STRIPPED_SE_FIELDS: &[&str] = &["approval", "trustReadOnlyHint", "tier", "description"];

/// 原始配置里的字段算「带了」：键存在且值不是 `null` / 空白字符串。非字符串值也算带了
/// （`parse_import` 会静默丢掉，但 Agent 的意图仍是设定它，按拒收处理更稳妥）。
fn is_set(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::String(text) => !text.trim().is_empty(),
        _ => true,
    }
}

/// 任一服务器带了 [`FORBIDDEN_FIELDS`] 里的字段就整体拒绝；消息写明服务器名与字段名。
pub fn check_forbidden(servers: &Map<String, Value>) -> McpResult<()> {
    let mut hits = Vec::new();
    for (server, config) in servers {
        let Value::Object(config) = config else {
            continue;
        };
        for field in FORBIDDEN_FIELDS {
            if config.get(*field).is_some_and(is_set) {
                hits.push(format!("`{server}`.`{field}`"));
            }
        }
    }
    if hits.is_empty() {
        return Ok(());
    }
    Err(McpError::new(
        LOCAL_MCP_INSTALL_FIELD_FORBIDDEN,
        format!(
            "mcp_install cannot set {}: these fields must be configured by the user manually in Abilities › MCP; \
             remove them and preview again",
            hits.join(", ")
        ),
    ))
}

/// 把 `stabledge.{approval, trustReadOnlyHint, tier, description}` 恢复成默认值，返回被剥掉的字段名。
///
/// 理由：这些字段影响审批或信任（如 `approval=writes` + `trustReadOnlyHint=true` 会让用户信任后
/// 自报只读的工具免审批执行），而审批卡上不展示，所以不接受 Agent 设定；用户可以在能力页改。
/// 剥掉时不报错（不让安装失败），只记 warn —— 卡片视图没有 notes / warnings 字段，今晚不扩前端。
///
/// `enabledTools` / `disabledTools` / 各项超时保持原样：它们只能缩小可用工具的范围或调整超时，
/// 不能让任何调用免审批。
pub fn strip_agent_overrides(draft: &mut McpServerDraft) -> Vec<&'static str> {
    let defaults = McpServerDraft::named(&draft.name);
    let mut stripped = Vec::new();
    if draft.approval != defaults.approval {
        draft.approval = defaults.approval;
        stripped.push(STRIPPED_SE_FIELDS[0]);
    }
    if draft.trust_read_only_hint != defaults.trust_read_only_hint {
        draft.trust_read_only_hint = defaults.trust_read_only_hint;
        stripped.push(STRIPPED_SE_FIELDS[1]);
    }
    if draft.tier != defaults.tier {
        draft.tier = defaults.tier;
        stripped.push(STRIPPED_SE_FIELDS[2]);
    }
    if draft.description != defaults.description {
        draft.description = defaults.description;
        stripped.push(STRIPPED_SE_FIELDS[3]);
    }
    if !stripped.is_empty() {
        tracing::warn!(
            server = %draft.name,
            fields = ?stripped,
            "mcp_install: stabledge fields set by the agent were reset to defaults"
        );
    }
    stripped
}
