//! 导入时读取 SE 专有子对象 `"stabledge": {...}`（§7.1）；数值越界钳到上下限并提示。

use super::super::constants::{
    IDLE_TIMEOUT_MAX_MIN, IDLE_TIMEOUT_MIN_MIN, OUTPUT_TOKEN_LIMIT_MAX, OUTPUT_TOKEN_LIMIT_MIN,
    STARTUP_TIMEOUT_MAX_SEC, STARTUP_TIMEOUT_MIN_SEC, TOOL_TIMEOUT_MAX_SEC, TOOL_TIMEOUT_MIN_SEC,
};
use super::super::constants_oauth::SE_FIELD_OAUTH;
use super::super::constants_remote::{SE_FIELD_ALLOW_PRIVATE_NETWORK, SE_FIELD_NO_SYSTEM_PROXY};
use super::super::constants_text::{APPROVAL_MODES, TIERS};
use super::super::types::McpServerDraft;
use super::super::types_oauth::McpOAuthConfig;
use serde_json::{Map, Value};

fn bounded(
    value: Option<&Value>,
    min: u32,
    max: u32,
    field: &str,
    warnings: &mut Vec<String>,
) -> Option<u32> {
    let raw = value?.as_u64()?;
    let clamped = raw.clamp(u64::from(min), u64::from(max));
    if clamped != raw {
        warnings.push(format!("`stabledge.{field}` clamped to {clamped}"));
    }
    u32::try_from(clamped).ok()
}

fn strings(value: Option<&Value>) -> Option<Vec<String>> {
    value?.as_array().map(|items| {
        items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    })
}

/// `stabledge.oauth`：`true` 声明走 OAuth（全部自动发现），对象可带 `scopes` / `resource`，`false` 不走。
/// 是否远程、scope / resource 是否合法由 `validate_draft` 统一校验。
fn oauth_config(value: &Value, warnings: &mut Vec<String>) -> Option<Option<McpOAuthConfig>> {
    match value {
        Value::Bool(true) => Some(Some(McpOAuthConfig::default())),
        Value::Bool(false) | Value::Null => Some(None),
        Value::Object(_) => match serde_json::from_value(value.clone()) {
            Ok(config) => Some(Some(config)),
            Err(_) => {
                warnings.push(format!(
                    "`stabledge.{SE_FIELD_OAUTH}` is malformed and was ignored"
                ));
                None
            }
        },
        _ => {
            warnings.push(format!(
                "`stabledge.{SE_FIELD_OAUTH}` must be true or an object; ignored"
            ));
            None
        }
    }
}

pub fn apply_stabledge(
    draft: &mut McpServerDraft,
    se: &Map<String, Value>,
    warnings: &mut Vec<String>,
) {
    if let Some(tier) = se.get("tier").and_then(Value::as_str) {
        if TIERS.contains(&tier) {
            draft.tier = tier.to_owned();
        } else {
            warnings.push(format!("unknown tier `{tier}` ignored"));
        }
    }
    if let Some(approval) = se.get("approval").and_then(Value::as_str) {
        if APPROVAL_MODES.contains(&approval) {
            draft.approval = approval.to_owned();
        } else {
            warnings.push(format!("unknown approval `{approval}` ignored"));
        }
    }
    if let Some(description) = se.get("description").and_then(Value::as_str) {
        draft.description = Some(description.to_owned());
    }
    if let Some(list) = strings(se.get("disabledTools")) {
        draft.disabled_tools = list;
    }
    if let Some(list) = strings(se.get("enabledTools")) {
        draft.enabled_tools = Some(list);
    }
    if let Some(flag) = se.get("trustReadOnlyHint").and_then(Value::as_bool) {
        draft.trust_read_only_hint = flag;
    }
    if let Some(flag) = se.get("required").and_then(Value::as_bool) {
        draft.required = flag;
    }
    if let Some(flag) = se.get(SE_FIELD_NO_SYSTEM_PROXY).and_then(Value::as_bool) {
        draft.no_system_proxy = flag;
    }
    if let Some(flag) = se
        .get(SE_FIELD_ALLOW_PRIVATE_NETWORK)
        .and_then(Value::as_bool)
    {
        draft.allow_private_network = flag;
    }
    if let Some(oauth) = se
        .get(SE_FIELD_OAUTH)
        .and_then(|value| oauth_config(value, warnings))
    {
        draft.oauth = oauth;
    }
    if let Some(v) = bounded(
        se.get("startupTimeoutSec"),
        STARTUP_TIMEOUT_MIN_SEC,
        STARTUP_TIMEOUT_MAX_SEC,
        "startupTimeoutSec",
        warnings,
    ) {
        draft.startup_timeout_sec = v;
    }
    if let Some(v) = bounded(
        se.get("toolTimeoutSec"),
        TOOL_TIMEOUT_MIN_SEC,
        TOOL_TIMEOUT_MAX_SEC,
        "toolTimeoutSec",
        warnings,
    ) {
        draft.tool_timeout_sec = v;
    }
    if let Some(v) = bounded(
        se.get("idleTimeoutMin"),
        IDLE_TIMEOUT_MIN_MIN,
        IDLE_TIMEOUT_MAX_MIN,
        "idleTimeoutMin",
        warnings,
    ) {
        draft.idle_timeout_min = v;
    }
    if let Some(v) = bounded(
        se.get("outputTokenLimit"),
        OUTPUT_TOKEN_LIMIT_MIN,
        OUTPUT_TOKEN_LIMIT_MAX,
        "outputTokenLimit",
        warnings,
    ) {
        draft.output_token_limit = v;
    }
}

#[cfg(test)]
mod oauth_tests {
    use super::*;
    use serde_json::json;

    fn apply(se: Value) -> (McpServerDraft, Vec<String>) {
        let mut draft = McpServerDraft::named("api");
        let mut warnings = Vec::new();
        apply_stabledge(&mut draft, se.as_object().unwrap(), &mut warnings);
        (draft, warnings)
    }

    #[test]
    fn oauth_field_accepts_true_object_and_false() {
        let (draft, warnings) = apply(json!({ "oauth": true }));
        assert_eq!(draft.oauth, Some(McpOAuthConfig::default()));
        assert!(warnings.is_empty());
        let (draft, _) = apply(json!({
            "oauth": { "scopes": ["read", "write"], "resource": "https://mcp.example.com/mcp" }
        }));
        let config = draft.oauth.unwrap();
        assert_eq!(config.scopes, vec!["read", "write"]);
        assert_eq!(
            config.resource.as_deref(),
            Some("https://mcp.example.com/mcp")
        );
        let (draft, _) = apply(json!({ "oauth": false }));
        assert!(draft.oauth.is_none());
    }

    #[test]
    fn malformed_oauth_field_is_ignored_with_a_warning() {
        let (draft, warnings) = apply(json!({ "oauth": "yes" }));
        assert!(draft.oauth.is_none());
        assert_eq!(warnings.len(), 1);
        let (draft, warnings) = apply(json!({ "oauth": { "scopes": "read" } }));
        assert!(draft.oauth.is_none());
        assert_eq!(warnings.len(), 1);
    }
}
