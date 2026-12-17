//! `channel.login.*`：扫码接入新账号或在已有账号上重新扫码，调 `channel::qr_login_core`。
//!
//! 能不能扫码只看 [`ConnectorProvider::supports_qr_login`]，不按渠道名分支。码内容带登录令牌，
//! 宿主只回画好的模块矩阵（同 `mobile.pairing_code`），扫到的凭据留在宿主的扫码会话里直接进
//! keyring，线上只走会话 id、账号 id 和状态。

use serde_json::{json, Value};

use super::channel::view_of;
use super::views::{self, fields, keys, params};
use crate::channel::commands_core;
use crate::channel::config::ConnectorProvider;
use crate::channel::qr_login_core as core;
use crate::mobile::commands::MOBILE_QR_RENDER;
use crate::qr::render_modules;
use crate::tui_bridge::mobile::keys as mobile_keys;
use crate::tui_bridge::protocol::connect::codes;
use crate::tui_bridge::protocol::{optional_str, required_str, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;

/// 这个渠道能不能扫码；不能就回桥自己的码，客户端改走填凭据。
fn require_qr(provider: ConnectorProvider) -> Result<(), BridgeError> {
    if provider.supports_qr_login() {
        return Ok(());
    }
    let slug = provider.slug();
    Err(localized(
        codes::CHANNEL_LOGIN_UNSUPPORTED,
        keys::LOGIN_UNSUPPORTED,
        &[("provider", slug)],
    )
    .with_field(fields::PROVIDER, slug))
}

/// 取码。带 `account_id` 是重新扫码：账号必须是本机已有的扫码账号，否则算参数错。
pub(super) async fn start(params: &Value) -> BridgeResult {
    let provider = views::provider(params)?;
    require_qr(provider)?;
    let account_id = optional_str(params, params::ACCOUNT_ID);
    let state = crate::host::app_state();
    if let Some(account_id) = account_id {
        let config = commands_core::config(state).await;
        if !core::is_configured_account(&config, account_id.trim()) {
            return Err(views::bad_param(params::ACCOUNT_ID));
        }
    }
    let started = core::start(state).await.map_err(views::host_error)?;
    let modules = render_modules(&started.content)
        .map_err(|_| localized(MOBILE_QR_RENDER, mobile_keys::QR_FAILED, &[]))?;
    Ok(json!({
        "session_id": started.session_id,
        "qr_modules": modules,
        "reauth": account_id.is_some(),
    }))
}

/// 轮询一轮：回 `{state, account_id?}`；`account_id` 只在确认后有（扫到的账号标识，不是凭据）。
pub(super) async fn poll(params: &Value) -> BridgeResult {
    let session_id = required_str(params, params::SESSION_ID)?;
    let verify_code = optional_str(params, params::VERIFY_CODE);
    let state = crate::host::app_state();
    let polled = core::poll(state, session_id, verify_code)
        .await
        .map_err(views::host_error)?;
    Ok(json!({
        "state": views::to_value(&polled.state),
        "account_id": polled.bot_id,
    }))
}

/// 用这次扫到的凭据建号（不带 `account_id`）或原位换凭据（带 `account_id`）。
///
/// 只签令牌不套守卫：建号和换凭据在服务层里自己拿锁并校验令牌。两条路都要求 `session_id`
/// 就是宿主当前那次扫码，换了码的旧请求不会把新码的凭据存走。
pub(super) async fn finish(params: &Value) -> BridgeResult {
    let session_id = required_str(params, params::SESSION_ID)?;
    let state = crate::host::app_state();
    let saved = match optional_str(params, params::ACCOUNT_ID) {
        Some(account_id) => {
            let model_key = optional_str(params, params::MODEL_KEY).map(str::to_owned);
            let confirm = views::flag(params, params::CONFIRM_IDENTITY_CHANGE)?;
            let token = views::scope_token(state)?;
            core::reauthorize(
                state,
                Some(session_id),
                account_id,
                model_key,
                confirm,
                &token,
            )
            .await
        }
        None => {
            let model_key = required_str(params, params::MODEL_KEY)?;
            let permission = views::permission(params)?;
            let token = views::scope_token(state)?;
            core::create_account(state, Some(session_id), permission, model_key, &token).await
        }
    }
    .map_err(views::host_error)?;
    view_of(&saved).await
}

/// 放弃这次扫码；不是当前那次就什么都不做。
pub(super) async fn cancel(params: &Value) -> BridgeResult {
    let session_id = required_str(params, params::SESSION_ID)?;
    core::cancel(crate::host::app_state(), session_id).await;
    Ok(json!({}))
}
