//! S7 个人令牌连接代码托管账号（plan-c-t1b §4）：`forge.token.url` 给令牌创建页地址，
//! `forge.account.add` 校验令牌并登记账号。
//!
//! 登记与图形版 `forge_account_add` 是同一套（`forge::accounts::add_account`）：联网校验令牌，
//! 通过后令牌只进 OS Keyring。令牌取出后放进 `Zeroizing`，不进日志、不进应答；错误原样回
//! `FORGE_*` 码，`message` 由桥按自己的文案键重新生成（下游文案只进宿主日志前也不带令牌）。

use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::protocol::account::keys;
use super::protocol::{optional_str, required_str, BridgeError, BridgeResult};
use super::text::localized;
use super::LOG_TARGET;
use crate::commands::scope_guard::require_current_scope;
use crate::forge::accounts::{add_account, normalize_host, AccountAddInput};
use crate::forge::token_pages::{default_host, is_plain_http, page_url, parse_platform};
use crate::forge::types::{ForgeAccountInfo, ForgeError, ForgePlatform};

/// 请求参数名。
const PARAM_PLATFORM: &str = "platform";
const PARAM_HOST: &str = "host";
const PARAM_TOKEN: &str = "token";
const PARAM_INSECURE: &str = "allow_insecure_http";
/// 作用域守卫日志里的操作名。
const OPERATION: &str = "tui.forge.account.add";
/// 下游错误可重试时带的标记（同 `auth.change_password`）。
const RETRYABLE_FIELD: &str = "retryable";

fn platform_param(params: &Value) -> Result<ForgePlatform, BridgeError> {
    let raw = required_str(params, PARAM_PLATFORM)?;
    parse_platform(raw).ok_or_else(|| {
        localized(
            super::protocol::codes::BAD_REQUEST,
            super::mode::keys::BAD_PARAM,
            &[("name", PARAM_PLATFORM)],
        )
    })
}

fn insecure_param(params: &Value) -> bool {
    params.get(PARAM_INSECURE).and_then(Value::as_bool) == Some(true)
}

/// 下游 `FORGE_*` 错误：码原样回，文案重新生成，可重试的带 `retryable`。
pub(super) fn forge_failed(error: &ForgeError) -> BridgeError {
    let failed = localized(error.code, keys::FORGE_FAILED, &[("code", error.code)]);
    if error.retryable {
        failed.with_field(RETRYABLE_FIELD, true)
    } else {
        failed
    }
}

/// 这个主机能不能改用设备码登录（`/forge-login`），与 `forge.oauth.start` 的开放范围一致。
pub(super) fn has_device_flow(platform: ForgePlatform, host: &str) -> bool {
    crate::forge::oauth::device_targets().any(|(p, h)| p == platform && h == host)
}

/// `forge.token.url`：不联网、不开浏览器。
pub(super) fn url(params: &Value) -> BridgeResult {
    let platform = platform_param(params)?;
    let allow_insecure = insecure_param(params);
    let raw = optional_str(params, PARAM_HOST).unwrap_or(default_host(platform));
    let host = normalize_host(raw, allow_insecure).map_err(|e| forge_failed(&e))?;
    let insecure = allow_insecure && is_plain_http(raw);
    Ok(json!({
        "url": page_url(platform, &host, insecure),
        "host": host,
        "device_flow": has_device_flow(platform, &host),
    }))
}

/// 账号信息的桥上形状（蛇形字段，不含令牌）。
pub(super) fn account_view(info: &ForgeAccountInfo) -> Value {
    json!({
        "key": info.key,
        "platform": info.platform.as_str(),
        "host": info.host,
        "login": info.login,
        "scopes": info.scopes,
        "missing_scopes": info.missing_scopes,
        "allow_insecure_http": info.allow_insecure_http,
        "token_mask": info.token_mask,
        "added_at": info.added_at,
        "origin": serde_json::to_value(info.origin).unwrap_or(Value::Null),
    })
}

/// `forge.account.add`。
pub(super) async fn add(params: &Value) -> BridgeResult {
    let platform = platform_param(params)?;
    let host = required_str(params, PARAM_HOST)?.to_owned();
    let token = Zeroizing::new(required_str(params, PARAM_TOKEN)?.to_owned());
    let allow_insecure_http = insecure_param(params);
    let state = crate::host::app_state();
    // 联网校验期间不持有账号写锁（同图形版）；存储的用户作用域在 `store` 时已固定。
    let scope = state.issue_account_scope_token();
    require_current_scope(state, scope.as_ref(), OPERATION)?;
    let input = AccountAddInput {
        platform,
        host: &host,
        token: &token,
        allow_insecure_http,
    };
    match add_account(&crate::commands::forge::store(state), input).await {
        Ok(info) => {
            tracing::info!(target: LOG_TARGET, platform = platform.as_str(), host = %info.host, "tui forge account added");
            Ok(account_view(&info))
        }
        Err(error) => {
            tracing::info!(target: LOG_TARGET, platform = platform.as_str(), code = error.code, "tui forge account add failed");
            Err(forge_failed(&error))
        }
    }
}

#[cfg(test)]
#[path = "forge_token_tests.rs"]
mod tests;
