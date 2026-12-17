use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginCredentialLocation {
    Header,
    Query,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginCredentialKind {
    #[default]
    Static,
    // 11-23：写死取值。serde 的 snake_case 得 `oauth2`（与清单 schema 一致），specta 却生成 `oauth_2`。
    #[serde(rename = "oauth2")]
    Oauth2,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginOAuthCallbackMode {
    CustomScheme,
    Loopback,
    // 回调落在 UB 的固定地址，宿主轮询 UB 取令牌（`plugin::oauth::relay`）。
    HttpsRelay,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginOAuthClientAuth {
    #[default]
    None,
    ClientSecretPost,
    ClientSecretBasic,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginOAuthTokenRequestEncoding {
    #[default]
    Form,
    Json,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginOAuthTokenMethod {
    Get,
    #[default]
    Post,
}

fn default_access_token_pointer() -> String {
    "/access_token".to_owned()
}

fn default_refresh_token_pointer() -> String {
    "/refresh_token".to_owned()
}

fn default_expires_in_pointer() -> String {
    "/expires_in".to_owned()
}

fn default_token_type_pointer() -> String {
    "/token_type".to_owned()
}

fn default_error_pointer() -> String {
    "/error".to_owned()
}

fn default_error_description_pointer() -> String {
    "/error_description".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginOAuthResponseMapping {
    #[serde(default = "default_access_token_pointer")]
    pub access_token: String,
    #[serde(default = "default_refresh_token_pointer")]
    pub refresh_token: String,
    #[serde(default = "default_expires_in_pointer")]
    pub expires_in: String,
    #[serde(default = "default_token_type_pointer")]
    pub token_type: String,
    #[serde(default = "default_error_pointer")]
    pub error: String,
    #[serde(default = "default_error_description_pointer")]
    pub error_description: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[specta(optional)]
    pub metadata: BTreeMap<String, String>,
}

impl Default for PluginOAuthResponseMapping {
    fn default() -> Self {
        Self {
            access_token: default_access_token_pointer(),
            refresh_token: default_refresh_token_pointer(),
            expires_in: default_expires_in_pointer(),
            token_type: default_token_type_pointer(),
            error: default_error_pointer(),
            error_description: default_error_description_pointer(),
            metadata: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginOAuthManifest {
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    // `https_relay` 下不写，由 UB 的 clients 配置给出。
    #[serde(default)]
    pub client_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scopes: Vec<String>,
    pub callback_mode: PluginOAuthCallbackMode,
    #[serde(default)]
    pub client_auth: PluginOAuthClientAuth,
    #[serde(default)]
    pub token_request_encoding: PluginOAuthTokenRequestEncoding,
    #[serde(default)]
    pub token_method: PluginOAuthTokenMethod,
    #[serde(default)]
    pub response: PluginOAuthResponseMapping,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub authorization_params: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub token_params: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoke_endpoint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginCredentialInjection {
    pub location: PluginCredentialLocation,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub prefix: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginCredentialManifest {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub kind: PluginCredentialKind,
    pub worker: String,
    pub allowed_origins: Vec<String>,
    pub injection: PluginCredentialInjection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth2: Option<PluginOAuthManifest>,
}

#[cfg(test)]
mod wire_tests {
    use super::PluginCredentialKind;

    // 11-23：写回去也得是 `oauth2`，生成的前端类型同此值（从 manifest/tests.rs 移来，那边已超行数上限）。
    #[test]
    fn credential_kind_wire_values() {
        let kind = serde_json::to_value(PluginCredentialKind::Oauth2).unwrap();
        assert_eq!(kind, "oauth2");
        assert_eq!(
            serde_json::to_value(PluginCredentialKind::Static).unwrap(),
            "static"
        );
    }
}
