//! `turn.send.unattended`（Q-318 G3，桥 1.9.0，能力 `turn.unattended`）：命令行（`stabledge exec` /
//! `stabledge acp`）起的无人值守轮。
//!
//! 权限档取请求里的 `unattended_profile` 与用户设置 `cli_unattended_profile`（S1，缺省只读）中更严的一个，
//! 请求不给档就用设置档，所以永远不会比用户在设置里允许的更宽。设置读不出来按只读。之后和定时轮一样
//! 设 `unattended` / `unattended_profile`，审批由 sidecar 按档代答，硬例外照旧拦下。

use serde_json::Value;

use super::mode::keys::BAD_PARAM;
use super::protocol::{codes, BridgeError};
use super::text::localized;
use super::LOG_TARGET;
use crate::channel::config::RemotePermission;
use crate::commands::agent::request::SendMessageRequest;

/// `turn.send` 的参数名，也是应答里回显生效档的字段名。
pub(super) const PARAM: &str = "unattended";
pub(super) const PARAM_PROFILE: &str = "unattended_profile";

/// 请求要无人值守；`requested` 是请求自己给的档（没给按设置档）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Unattended {
    pub requested: Option<RemotePermission>,
}

fn bad_param(name: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, BAD_PARAM, &[("name", name)])
}

/// 取出并校验：没给、`null`、`false` 都是普通轮。`unattended` 不是布尔、`unattended_profile` 不认识，
/// 或者没要无人值守却给了档，都回 `TUI_BRIDGE_BAD_REQUEST`；调用方要在写任何东西之前调它。
pub(super) fn parse(params: &Value) -> Result<Option<Unattended>, BridgeError> {
    let wanted = match params.get(PARAM) {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(_) => return Err(bad_param(PARAM)),
    };
    let requested = match params.get(PARAM_PROFILE) {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            value
                .as_str()
                .and_then(RemotePermission::parse)
                .ok_or_else(|| bad_param(PARAM_PROFILE))?,
        ),
    };
    match (wanted, requested) {
        (false, None) => Ok(None),
        (false, Some(_)) => Err(bad_param(PARAM_PROFILE)),
        (true, requested) => Ok(Some(Unattended { requested })),
    }
}

/// 请求档与设置档取更严的一个（[`RemotePermission`] 的 `Ord` 从严到宽）。
pub(super) fn effective(
    requested: Option<RemotePermission>,
    ceiling: RemotePermission,
) -> RemotePermission {
    requested.map_or(ceiling, |requested| requested.min(ceiling))
}

/// 读当前账号的设置档（读不出来按只读），算出这一轮的生效档。
pub(super) async fn resolve(
    state: &crate::state::AppState,
    unattended: Unattended,
) -> RemotePermission {
    let root = state.user_root();
    let ceiling = crate::runtime::spawn_blocking(move || {
        crate::security::user_config::UserConfig::load(&root).cli_unattended_profile
    })
    .await
    .unwrap_or_else(|error| {
        tracing::warn!(target: LOG_TARGET, %error, "cli unattended profile not readable");
        RemotePermission::default()
    });
    effective(unattended.requested, ceiling)
}

/// 把这一轮改成无人值守轮。
pub(super) fn apply(request: &mut SendMessageRequest, profile: RemotePermission) {
    request.unattended = Some(true);
    request.unattended_profile = Some(profile.profile().to_owned());
}

#[cfg(test)]
#[path = "turn_unattended_tests.rs"]
mod tests;
