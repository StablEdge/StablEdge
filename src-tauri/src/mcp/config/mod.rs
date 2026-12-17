//! 配置：存储、导入解析、变量插值、启动指纹，以及用户提交的草稿校验。

pub mod client_cert;
pub mod client_cert_meta;
pub mod credentials;
pub mod fingerprint;
pub mod import;
pub mod interpolate;
pub mod remote;
pub mod secret_like;
mod stabledge_fields;
pub mod store;

use super::codes::{McpError, McpResult, LOCAL_MCP_TRANSPORT_UNSUPPORTED};
use super::constants::{
    CONFIG_LIST_MAX_ITEMS, DESCRIPTION_MAX_CHARS, IDLE_TIMEOUT_MAX_MIN, IDLE_TIMEOUT_MIN_MIN,
    OUTPUT_TOKEN_LIMIT_MAX, OUTPUT_TOKEN_LIMIT_MIN, STARTUP_TIMEOUT_MAX_SEC,
    STARTUP_TIMEOUT_MIN_SEC, TOOL_TIMEOUT_MAX_SEC, TOOL_TIMEOUT_MIN_SEC,
};
use super::constants_text::{
    APPROVAL_MODES, SCOPES, SCOPE_PROJECT_LOCAL, TIERS, TIER_UNRESTRICTED, TRANSPORT_STDIO,
};
use super::naming::validate_server_name;
use super::types::McpServerDraft;
use remote::{is_remote_transport, validate_remote};

fn in_range(value: u32, min: u32, max: u32, field: &str) -> McpResult<()> {
    if (min..=max).contains(&value) {
        Ok(())
    } else {
        Err(McpError::config(format!(
            "`{field}` must be within {min}..={max}"
        )))
    }
}

/// 保存前的校验：接受 stdio 与 Streamable HTTP（旧 HTTP+SSE 不支持），只开放「本电脑」档。
pub fn validate_draft(draft: &McpServerDraft) -> McpResult<()> {
    validate_server_name(&draft.name).map_err(McpError::config)?;
    if !SCOPES.contains(&draft.scope.as_str()) {
        return Err(McpError::config(format!(
            "unsupported scope `{}`",
            draft.scope
        )));
    }
    if (draft.scope == SCOPE_PROJECT_LOCAL) != draft.project_id.is_some() {
        return Err(McpError::config(
            "project_id is required exactly for project_local scope",
        ));
    }
    if draft.transport != TRANSPORT_STDIO && !is_remote_transport(&draft.transport) {
        return Err(McpError::new(
            LOCAL_MCP_TRANSPORT_UNSUPPORTED,
            format!(
                "transport `{}` is not supported; use stdio, http or sse",
                draft.transport
            ),
        ));
    }
    if !TIERS.contains(&draft.tier.as_str()) {
        return Err(McpError::config(format!("unknown tier `{}`", draft.tier)));
    }
    if draft.tier != TIER_UNRESTRICTED {
        return Err(McpError::new(
            LOCAL_MCP_TRANSPORT_UNSUPPORTED,
            format!("tier `{}` is not available yet", draft.tier),
        ));
    }
    if is_remote_transport(&draft.transport) {
        validate_remote(draft)?;
    } else if draft
        .command
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
    {
        return Err(McpError::config("stdio server needs a command"));
    }
    if !APPROVAL_MODES.contains(&draft.approval.as_str()) {
        return Err(McpError::config(format!(
            "unknown approval `{}`",
            draft.approval
        )));
    }
    credentials::validate_meta(draft).map_err(McpError::config)?;
    client_cert_meta::validate(draft).map_err(McpError::config)?;
    super::oauth::config::validate_oauth(draft).map_err(McpError::config)?;
    let list_len = draft.args.len()
        + draft.env.len()
        + draft.headers.len()
        + draft.disabled_tools.len()
        + draft.enabled_tools.as_ref().map_or(0, Vec::len);
    if list_len > CONFIG_LIST_MAX_ITEMS {
        return Err(McpError::config("too many args / env / tool entries"));
    }
    if draft
        .description
        .as_ref()
        .is_some_and(|d| d.chars().count() > DESCRIPTION_MAX_CHARS)
    {
        return Err(McpError::config("description too long"));
    }
    in_range(
        draft.startup_timeout_sec,
        STARTUP_TIMEOUT_MIN_SEC,
        STARTUP_TIMEOUT_MAX_SEC,
        "startupTimeoutSec",
    )?;
    in_range(
        draft.tool_timeout_sec,
        TOOL_TIMEOUT_MIN_SEC,
        TOOL_TIMEOUT_MAX_SEC,
        "toolTimeoutSec",
    )?;
    in_range(
        draft.idle_timeout_min,
        IDLE_TIMEOUT_MIN_MIN,
        IDLE_TIMEOUT_MAX_MIN,
        "idleTimeoutMin",
    )?;
    in_range(
        draft.output_token_limit,
        OUTPUT_TOKEN_LIMIT_MIN,
        OUTPUT_TOKEN_LIMIT_MAX,
        "outputTokenLimit",
    )
}

/// 工具可用性（§7.2）：两者都有时先 enabled 后剔除 disabled。
pub fn tool_allowed_by_config(draft: &McpServerDraft, tool: &str) -> bool {
    let listed = draft
        .enabled_tools
        .as_ref()
        .is_none_or(|enabled| enabled.iter().any(|t| t == tool));
    listed && !draft.disabled_tools.iter().any(|t| t == tool)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok_draft() -> McpServerDraft {
        let mut draft = McpServerDraft::named("time");
        draft.command = Some("uvx".into());
        draft
    }

    #[test]
    fn validation_rules() {
        assert!(validate_draft(&ok_draft()).is_ok());
        let mut unknown = ok_draft();
        unknown.transport = "websocket".into();
        assert_eq!(
            validate_draft(&unknown).unwrap_err().code,
            LOCAL_MCP_TRANSPORT_UNSUPPORTED
        );
        let mut legacy = McpServerDraft::named("old");
        legacy.transport = "sse".into();
        assert!(validate_draft(&legacy).is_err(), "sse needs a url");
        legacy.url = Some("https://mcp.example.com/sse".into());
        assert!(validate_draft(&legacy).is_ok());
        let mut remote = McpServerDraft::named("api");
        remote.transport = crate::mcp::constants_text::TRANSPORT_HTTP.into();
        assert!(validate_draft(&remote).is_err(), "http needs a url");
        remote.url = Some("https://mcp.example.com/mcp".into());
        assert!(validate_draft(&remote).is_ok());
        let mut no_cmd = ok_draft();
        no_cmd.command = None;
        assert!(validate_draft(&no_cmd).is_err());
        let mut timeout = ok_draft();
        timeout.tool_timeout_sec = 0;
        assert!(validate_draft(&timeout).is_err());
        let mut project = ok_draft();
        project.scope = SCOPE_PROJECT_LOCAL.into();
        assert!(validate_draft(&project).is_err());
        project.project_id = Some("ws".into());
        assert!(validate_draft(&project).is_ok());
    }

    #[test]
    fn enabled_then_disabled() {
        let mut draft = ok_draft();
        assert!(tool_allowed_by_config(&draft, "a"));
        draft.enabled_tools = Some(vec!["a".into(), "b".into()]);
        draft.disabled_tools = vec!["b".into()];
        assert!(tool_allowed_by_config(&draft, "a"));
        assert!(!tool_allowed_by_config(&draft, "b"));
        assert!(!tool_allowed_by_config(&draft, "c"));
    }
}
