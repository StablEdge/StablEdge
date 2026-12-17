//! 插件 OAuth 的服务层（方案 C O1，对齐稿 v2 §9.5）：图形版命令和终端桥都调这里。
//!
//! - [`begin`]：`BrowserMode::Always` 是图形版的行为（开不了浏览器就取消、报
//!   `PLUGIN_OAUTH_BROWSER_OPEN_FAILED`）；`Auto` / `Never` 是桥的行为（开不了降级成显示链接，
//!   不取消）。custom_scheme 插件在纯终端也照常发起：用户把浏览器跳到的 `stabledge://…` 地址粘回来，
//!   走 [`complete_manual`] 的同一套校验（Q-268）；
//! - [`complete_manual`] / [`cancel`]：按 `flow_id`；
//! - [`status`]：每个 OAuth 凭据一行（`authorized` / `not_authorized` / `reauth_required` / `pending`）；
//! - [`disconnect`] / [`client_secret_set`]：写操作，账号写锁下核对作用域令牌。
//!
//! 服务层不知道「连接」：flow 归哪个桥连接由桥层记。secret、回调地址不进日志与错误文本。

use super::{PluginFlowBegun, PluginOAuthBeginResult};
use crate::commands::error::SerializableError;
use crate::commands::scope_guard::account_write_guard;
use crate::host::oauth_flow::{BrowserMode, FlowStarted, ManualError};
use crate::plugin::manifest::{PluginCredentialKind, PluginOAuthClientAuth};
use crate::state::{AccountScopeToken, AppState};

pub type ServiceResult<T> = Result<T, SerializableError>;

/// `plugin.oauth.status` 的 `kind`：只列 OAuth 凭据。
pub const KIND_OAUTH2: &str = "oauth2";
/// `plugin.oauth.status` 的四种 `status`（tui `oauth::Credential::status_key` 逐字对应）。
pub const STATUS_AUTHORIZED: &str = "authorized";
pub const STATUS_NOT_AUTHORIZED: &str = "not_authorized";
pub const STATUS_REAUTH_REQUIRED: &str = "reauth_required";
pub const STATUS_PENDING: &str = "pending";
const OP_CLIENT_SECRET_SET: &str = "plugin_oauth_client_secret_set";
const OP_DISCONNECT: &str = "plugin_oauth_disconnect";

/// 一个 OAuth 凭据的授权状态（`plugin.oauth.status` 的一行）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct CredentialAuthStatus {
    pub credential_id: String,
    pub kind: &'static str,
    pub status: &'static str,
    /// 要先 `plugin.oauth.client_secret.set` 才能发起。
    pub needs_client_secret: bool,
}

/// 终端发起的结果：通用的 flow，加上这次回调怎么回来（取插件声明的 `callback_mode`：
/// `loopback` / `custom_scheme` / `https_relay`，同图形版 `PluginOAuthBeginResult::callback_mode`）。
#[derive(Debug)]
pub struct TerminalBegun {
    pub flow: FlowStarted,
    pub callback_kind: String,
}

#[path = "service_lookup.rs"]
mod lookup;
use lookup::installed_oauth_declaration;
pub(crate) use lookup::{credential_error, oauth_declaration, oauth_error};

/// 发起并按 `mode` 开浏览器；返回发起结果与浏览器开没开成。
async fn start(
    state: &AppState,
    plugin_id: &str,
    credential_id: &str,
    mode: BrowserMode,
) -> ServiceResult<(PluginFlowBegun, bool)> {
    let scope = state.account_scope_snapshot();
    let (version, declaration) = installed_oauth_declaration(state, plugin_id, credential_id)?;
    let begun = state
        .plugin_oauth
        .begin_flow(&scope, plugin_id, &version, &declaration)
        .await
        .map_err(oauth_error)?;
    if mode != BrowserMode::Always {
        let opened = mode.open_for_terminal(&begun.result.authorization_url);
        return Ok((begun, opened));
    }
    if let Err(error) = crate::security::open_url_str(&begun.result.authorization_url) {
        state.plugin_oauth.cancel_plugin(plugin_id).await;
        return Err(SerializableError::retryable(
            "PLUGIN_OAUTH_BROWSER_OPEN_FAILED",
            error.to_string(),
        ));
    }
    Ok((begun, true))
}

/// 图形版「连接」按钮：行为同改造前（开不了浏览器就取消）。
pub async fn begin_gui(
    state: &AppState,
    plugin_id: &str,
    credential_id: &str,
) -> ServiceResult<PluginOAuthBeginResult> {
    let (begun, _) = start(state, plugin_id, credential_id, BrowserMode::Always).await?;
    Ok(begun.result)
}

/// 终端发起：返回授权页、回调地址与倒计时；浏览器开不了不取消（`browser_opened: false`）。
/// 只有中转回调不收粘贴；custom_scheme 的 `redirect_uri` 是 `stabledge://…`，粘回来的地址按它校验。
pub async fn begin(
    state: &AppState,
    plugin_id: &str,
    credential_id: &str,
    mode: BrowserMode,
) -> ServiceResult<TerminalBegun> {
    let (begun, browser_opened) = start(state, plugin_id, credential_id, mode).await?;
    let callback_kind = begun.result.callback_mode;
    let flow = FlowStarted {
        flow_id: begun.flow_id,
        url: begun.result.authorization_url,
        redirect_uri: Some(begun.redirect_uri),
        user_code: None,
        expires_at_ms: begun.result.expires_at.saturating_mul(1000),
        interval_secs: None,
        browser_opened,
        manual_paste: callback_kind != super::relay::CALLBACK_MODE,
        done: begun.done,
    };
    Ok(TerminalBegun {
        flow,
        callback_kind,
    })
}

/// 把浏览器地址栏里的回调地址交回来（校验同真实回调）。
pub async fn complete_manual(
    state: &AppState,
    flow_id: &str,
    callback_url: &str,
) -> Result<(), ManualError> {
    state
        .plugin_oauth
        .complete_manual(flow_id, callback_url)
        .await
}

/// 取消一次授权；返回有没有这次授权。
pub async fn cancel(state: &AppState, flow_id: &str) -> bool {
    state.plugin_oauth.cancel_flow(flow_id).await
}

fn status_word(authorized: bool, pending: bool, needs_reauthorization: bool) -> &'static str {
    if authorized {
        STATUS_AUTHORIZED
    } else if pending {
        STATUS_PENDING
    } else if needs_reauthorization {
        STATUS_REAUTH_REQUIRED
    } else {
        STATUS_NOT_AUTHORIZED
    }
}

/// 插件每个 OAuth 凭据的授权状态（只读，不联网）。
pub async fn status(state: &AppState, plugin_id: &str) -> ServiceResult<Vec<CredentialAuthStatus>> {
    let scope = state.account_scope_snapshot();
    let (_, declarations) = crate::plugin::credentials::declared(&scope.user_root, plugin_id)
        .map_err(credential_error)?;
    let mut rows = Vec::new();
    for declaration in declarations {
        if declaration.kind != PluginCredentialKind::Oauth2 {
            continue;
        }
        let current = state
            .plugin_oauth
            .status(&scope, plugin_id, &declaration)
            .map_err(oauth_error)?;
        let pending = state
            .plugin_oauth
            .has_pending(&scope, plugin_id, &declaration.id)
            .await;
        let client_auth = declaration.oauth2.as_ref().map(|oauth| oauth.client_auth);
        let secret_needed = client_auth.is_some_and(|auth| auth != PluginOAuthClientAuth::None);
        rows.push(CredentialAuthStatus {
            credential_id: declaration.id,
            kind: KIND_OAUTH2,
            status: status_word(current.authorized, pending, current.needs_reauthorization),
            needs_client_secret: secret_needed && !current.client_secret_configured,
        });
    }
    Ok(rows)
}

/// 存 OAuth client secret（账号写锁下）。public client 不收。
pub async fn client_secret_set(
    state: &AppState,
    scope_token: &AccountScopeToken,
    plugin_id: &str,
    credential_id: &str,
    secret: &str,
) -> ServiceResult<()> {
    let _scope_guard = account_write_guard(state, scope_token, OP_CLIENT_SECRET_SET).await?;
    if secret.is_empty() || secret.len() > crate::plugin::credentials::MAX_PLUGIN_CREDENTIAL_BYTES {
        return Err(SerializableError::new(
            "PLUGIN_CREDENTIAL_VALUE_INVALID",
            "OAuth client secret 不能为空且不能超过 16 KiB",
        ));
    }
    let scope = state.account_scope_snapshot();
    let declaration = oauth_declaration(&scope.user_root, plugin_id, credential_id)?;
    let client_auth = declaration.oauth2.as_ref().map(|oauth| oauth.client_auth);
    if client_auth == Some(PluginOAuthClientAuth::None) {
        return Err(SerializableError::new(
            "PLUGIN_OAUTH_CLIENT_SECRET_NOT_ALLOWED",
            "该 OAuth public client 不使用 client secret",
        ));
    }
    state
        .plugin_oauth
        .store_client_secret(&scope, plugin_id, credential_id, secret)
        .map_err(oauth_error)
}

/// 断开授权：先删本地令牌，再尽力向授权服务吊销。返回有没有发吊销请求（声明里有
/// `revoke_endpoint`）。
pub async fn disconnect(
    state: &AppState,
    scope_token: &AccountScopeToken,
    plugin_id: &str,
    credential_id: &str,
) -> ServiceResult<bool> {
    let _scope_guard = account_write_guard(state, scope_token, OP_DISCONNECT).await?;
    let scope = state.account_scope_snapshot();
    let declaration = oauth_declaration(&scope.user_root, plugin_id, credential_id)?;
    let revoked = declaration
        .oauth2
        .as_ref()
        .is_some_and(|oauth| oauth.revoke_endpoint.is_some());
    state
        .plugin_oauth
        .disconnect_with_revoke(&scope, plugin_id, &declaration)
        .await
        .map_err(oauth_error)?;
    Ok(revoked)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_words_follow_the_tui_literals_and_priority() {
        assert_eq!(status_word(true, true, true), "authorized");
        assert_eq!(status_word(false, true, true), "pending");
        assert_eq!(status_word(false, false, true), "reauth_required");
        assert_eq!(status_word(false, false, false), "not_authorized");
    }

    #[test]
    fn credential_errors_keep_the_code_prefix() {
        let error = credential_error("PLUGIN_CREDENTIAL_DB:locked");
        assert_eq!(error.code, "PLUGIN_CREDENTIAL_DB");
    }
}
