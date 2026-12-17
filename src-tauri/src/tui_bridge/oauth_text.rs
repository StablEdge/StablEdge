//! 授权失败给用户看的话：错误码（各领域现有的 `PLUGIN_OAUTH_*`、`LOCAL_MCP_*`、`FORGE_OAUTH_*`、
//! `LOCAL_CLI_*` 和桥自己的 `TUI_BRIDGE_OAUTH_*`）→ 文案键（`src/i18n/locales/<lang>/tui.json` 的
//! `bridge.oauth.*`）。同步返回的错误与 `*.oauth.completed` 推送用同一张表，写法同桥的错误对象。
//!
//! 授权服务器回来的描述可能夹带任意文本，不进文案；没列的码用 [`keys::FAILED`]（带 `{{code}}`）。

use serde_json::{Map, Value};

use super::protocol::{codes, BridgeError};
use super::text;
use crate::commands::error::SerializableError;

/// 文案键（`tui:bridge.oauth.*`）。
pub(super) mod keys {
    pub const DENIED: &str = "tui:bridge.oauth.denied";
    pub const EXPIRED: &str = "tui:bridge.oauth.expired";
    pub const FLOW_NOT_FOUND: &str = "tui:bridge.oauth.flowNotFound";
    pub const CANCELLED: &str = "tui:bridge.oauth.cancelled";
    pub const MANUAL_INVALID: &str = "tui:bridge.oauth.manualInvalid";
    pub const CALLBACK_INVALID: &str = "tui:bridge.oauth.callbackInvalid";
    pub const CLIENT_SECRET_REQUIRED: &str = "tui:bridge.oauth.clientSecretRequired";
    pub const CLIENT_SECRET_NOT_ALLOWED: &str = "tui:bridge.oauth.clientSecretNotAllowed";
    pub const CONTEXT_CHANGED: &str = "tui:bridge.oauth.contextChanged";
    pub const UNAVAILABLE: &str = "tui:bridge.oauth.unavailable";
    pub const TOKEN_FAILED: &str = "tui:bridge.oauth.tokenFailed";
    pub const KEYRING_FAILED: &str = "tui:bridge.oauth.keyringFailed";
    pub const NO_DEFAULT_FORGE: &str = "tui:bridge.oauth.noDefaultForge";
    pub const FORGE_NOT_SUPPORTED: &str = "tui:bridge.oauth.forgeNotSupported";
    pub const MCP_FAILED: &str = "tui:bridge.oauth.mcpFailed";
    pub const CLI_LOGIN_FAILED: &str = "tui:bridge.oauth.cliLoginFailed";
    pub const RELAY_FORBIDDEN: &str = "tui:bridge.oauth.relayForbidden";
    pub const RELAY_NOT_CONFIGURED: &str = "tui:bridge.oauth.relayNotConfigured";
    pub const RELAY_FAILED: &str = "tui:bridge.oauth.relayFailed";
    /// 中转授权上调 `complete_manual`（码仍是 `TUI_BRIDGE_OAUTH_CALLBACK_UNSUPPORTED`）。
    pub const MANUAL_UNSUPPORTED: &str = "tui:bridge.oauth.manualUnsupported";
    /// `{{code}}`：没列的错误码。
    pub const FAILED: &str = "tui:bridge.oauth.failed";
}

/// 错误码 → 文案键。
const CODE_KEYS: &[(&str, &str)] = &[
    ("PLUGIN_OAUTH_AUTHORIZATION_REJECTED", keys::DENIED),
    ("FORGE_OAUTH_DENIED", keys::DENIED),
    ("PLUGIN_OAUTH_STATE_EXPIRED", keys::EXPIRED),
    ("FORGE_OAUTH_EXPIRED", keys::EXPIRED),
    (codes::OAUTH_FLOW_NOT_FOUND, keys::FLOW_NOT_FOUND),
    ("FORGE_OAUTH_FLOW_NOT_FOUND", keys::FLOW_NOT_FOUND),
    ("LOCAL_MCP_CANCELLED", keys::CANCELLED),
    (codes::OAUTH_MANUAL_INVALID, keys::MANUAL_INVALID),
    ("PLUGIN_OAUTH_CALLBACK_INVALID", keys::CALLBACK_INVALID),
    ("PLUGIN_OAUTH_STATE_INVALID", keys::CALLBACK_INVALID),
    ("PLUGIN_OAUTH_SESSION_INVALID", keys::CALLBACK_INVALID),
    (
        "PLUGIN_OAUTH_CLIENT_SECRET_REQUIRED",
        keys::CLIENT_SECRET_REQUIRED,
    ),
    (
        "PLUGIN_OAUTH_CLIENT_SECRET_NOT_ALLOWED",
        keys::CLIENT_SECRET_NOT_ALLOWED,
    ),
    ("PLUGIN_OAUTH_CONTEXT_CHANGED", keys::CONTEXT_CHANGED),
    ("PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE", keys::UNAVAILABLE),
    ("PLUGIN_OAUTH_CALLBACK_UNAVAILABLE", keys::UNAVAILABLE),
    ("PLUGIN_OAUTH_TOKEN_REJECTED", keys::TOKEN_FAILED),
    ("PLUGIN_OAUTH_RESPONSE_INVALID", keys::TOKEN_FAILED),
    ("PLUGIN_OAUTH_KEYRING_FAILED", keys::KEYRING_FAILED),
    (codes::OAUTH_NO_DEFAULT_FORGE, keys::NO_DEFAULT_FORGE),
    ("FORGE_NOT_SUPPORTED", keys::FORGE_NOT_SUPPORTED),
    ("LOCAL_MCP_OAUTH_FAILED", keys::MCP_FAILED),
    ("LOCAL_CLI_CATALOG_LOGIN_FAILED", keys::CLI_LOGIN_FAILED),
    ("PLUGIN_OAUTH_RELAY_FORBIDDEN", keys::RELAY_FORBIDDEN),
    (
        "PLUGIN_OAUTH_RELAY_NOT_CONFIGURED",
        keys::RELAY_NOT_CONFIGURED,
    ),
    ("PLUGIN_OAUTH_RELAY_FAILED", keys::RELAY_FAILED),
];

/// 错误码的文案键与参数（没列的码报 `{{code}}`）。
fn key_for(code: &str) -> (&'static str, Vec<(&'static str, String)>) {
    match CODE_KEYS.iter().find(|(known, _)| *known == code) {
        Some((_, key)) => (*key, Vec::new()),
        None => (keys::FAILED, vec![("code", code.to_owned())]),
    }
}

/// 同步返回的授权错误：码照原样，文案按表映射。
pub(super) fn error(code: &str) -> BridgeError {
    let (key, params) = key_for(code);
    let params: Vec<(&str, &str)> = params.iter().map(|(n, v)| (*n, v.as_str())).collect();
    text::localized(code, key, &params)
}

/// 中转授权不收粘贴：码用 `TUI_BRIDGE_OAUTH_CALLBACK_UNSUPPORTED`，文案说明浏览器里同意后会自己生效。
pub(super) fn manual_unsupported() -> BridgeError {
    text::localized(
        codes::OAUTH_CALLBACK_UNSUPPORTED,
        keys::MANUAL_UNSUPPORTED,
        &[],
    )
}

/// 宿主服务返回的错误：码照原样，表里有的换成本地化文案（原文可能带授权服务器的描述）。
pub(super) fn host_error(error: SerializableError) -> BridgeError {
    if CODE_KEYS.iter().any(|(known, _)| *known == error.code) {
        return self::error(&error.code);
    }
    BridgeError::from(error)
}

/// `*.oauth.completed` 失败时的字段：`error_code`、`message`、`message_key`、`params`。
pub(super) fn failure_fields(code: &str) -> Map<String, Value> {
    let error = self::error(code);
    let params: Map<String, Value> = error
        .detail
        .params
        .iter()
        .map(|(name, value)| (name.clone(), Value::from(value.as_str())))
        .collect();
    let mut fields = Map::new();
    fields.insert("error_code".into(), Value::from(code));
    fields.insert("message".into(), Value::from(error.message));
    fields.insert(
        "message_key".into(),
        Value::from(error.detail.message_key.unwrap_or_default()),
    );
    fields.insert("params".into(), Value::Object(params));
    fields
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_renders_in_both_shipped_languages() {
        let mut all: Vec<&str> = CODE_KEYS.iter().map(|(_, key)| *key).collect();
        all.push(keys::FAILED);
        all.push(keys::MANUAL_UNSUPPORTED);
        for key in all {
            for locale in ["zh-CN", "en-US"] {
                let rendered = stabledge_tui_client::i18n::tf_in(locale, key, &[("code", "X")]);
                assert_ne!(rendered, key, "{locale} 缺文案 {key}");
            }
        }
    }

    #[test]
    fn known_codes_keep_the_code_and_unknown_codes_fall_back() {
        let known = error("PLUGIN_OAUTH_AUTHORIZATION_REJECTED");
        assert_eq!(known.code, "PLUGIN_OAUTH_AUTHORIZATION_REJECTED");
        assert_eq!(known.detail.message_key.as_deref(), Some(keys::DENIED));
        let unknown = error("PLUGIN_OAUTH_SOMETHING_NEW");
        assert_eq!(unknown.detail.message_key.as_deref(), Some(keys::FAILED));
        assert!(unknown.message.contains("PLUGIN_OAUTH_SOMETHING_NEW"));
    }

    #[test]
    fn host_errors_drop_the_raw_text_only_for_mapped_codes() {
        let raw = SerializableError::new("PLUGIN_OAUTH_TOKEN_REJECTED", "server said: secret-ish");
        let mapped = host_error(raw);
        assert!(!mapped.message.contains("secret-ish"));
        assert_eq!(
            mapped.detail.message_key.as_deref(),
            Some(keys::TOKEN_FAILED)
        );
        let other = host_error(SerializableError::new("PLUGIN_NOT_FOUND", "no such plugin"));
        assert_eq!(other.message, "no such plugin");
        assert!(other.detail.message_key.is_none());
    }

    #[test]
    fn completed_failures_carry_code_key_and_params() {
        let fields = failure_fields("LOCAL_MCP_CANCELLED");
        assert_eq!(fields["error_code"], "LOCAL_MCP_CANCELLED");
        assert_eq!(fields["message_key"], keys::CANCELLED);
        assert!(fields["params"].as_object().is_some_and(Map::is_empty));
        let fields = failure_fields("X_UNKNOWN");
        assert_eq!(fields["params"]["code"], "X_UNKNOWN");
    }
}
