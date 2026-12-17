//! `callback_mode: "https_relay"` 的额外清单规则。
//!
//! 中转模式下 client id、client secret 和换令牌请求都归 UB 的 clients 配置管，清单只声明授权页、
//! scope 和 metadata 映射；宿主拿到的令牌是 UB 归一过的形状，所以令牌字段的 JSON Pointer 只能用默认值，
//! `response.metadata` 的指针相对 UB 返回的 `raw_metadata`。

use super::*;

/// 非中转模式一律放行（由通用规则判）；中转模式下这些字段必须留空或保持默认。
pub(super) fn valid_relay_fields(oauth: &PluginOAuthManifest) -> bool {
    if oauth.callback_mode != PluginOAuthCallbackMode::HttpsRelay {
        return true;
    }
    let defaults = PluginOAuthResponseMapping::default();
    oauth.client_id.is_empty()
        && oauth.client_auth == PluginOAuthClientAuth::None
        && oauth.token_method == PluginOAuthTokenMethod::Post
        && oauth.token_request_encoding == PluginOAuthTokenRequestEncoding::Form
        && oauth.token_params.is_empty()
        && oauth.revoke_endpoint.is_none()
        && oauth.response.access_token == defaults.access_token
        && oauth.response.refresh_token == defaults.refresh_token
        && oauth.response.expires_in == defaults.expires_in
        && oauth.response.token_type == defaults.token_type
        && oauth.response.error == defaults.error
        && oauth.response.error_description == defaults.error_description
        && !oauth.response.metadata.contains_key("client_id")
}
