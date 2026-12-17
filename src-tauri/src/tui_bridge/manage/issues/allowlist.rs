//! `dispatch_allowlist.*`：派发白名单的列表、加入或续期、移出。走 `dispatch_allowlist_core`（联网）。
//! 加入 / 续期放宽同事派来任务的执行权限，移出收回权限，两者都要带 `confirm: true`。

use serde_json::Value;

use super::params::{names, optional_i64, require_confirm, required, to_json, token};
use crate::commands::dispatch_allowlist_core as core;
use crate::state::AppState;
use crate::tui_bridge::protocol::issues::methods;
use crate::tui_bridge::protocol::{BridgeError, BridgeResult};

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    let view = match method {
        methods::DISPATCH_ALLOWLIST_LIST => core::list(state).await?,
        methods::DISPATCH_ALLOWLIST_SET => {
            let (user_uuid, expires_at) = set_params(params)?;
            core::set(state, &token(state)?, user_uuid, expires_at).await?
        }
        methods::DISPATCH_ALLOWLIST_REMOVE => {
            let user_uuid = remove_params(params)?;
            core::remove(state, &token(state)?, user_uuid).await?
        }
        other => return Err(crate::tui_bridge::manage::unsupported(other)),
    };
    Ok(to_json(&view))
}

/// `dispatch_allowlist.set` 的参数：`(user_uuid, expires_at)`，要带确认。
pub(super) fn set_params(params: &Value) -> Result<(String, Option<i64>), BridgeError> {
    let user_uuid = required(params, names::USER_UUID)?;
    let expires_at = optional_i64(params, names::EXPIRES_AT)?;
    require_confirm(params)?;
    Ok((user_uuid, expires_at))
}

/// `dispatch_allowlist.remove` 的参数：`user_uuid`，要带确认。
pub(super) fn remove_params(params: &Value) -> Result<String, BridgeError> {
    let user_uuid = required(params, names::USER_UUID)?;
    require_confirm(params)?;
    Ok(user_uuid)
}
