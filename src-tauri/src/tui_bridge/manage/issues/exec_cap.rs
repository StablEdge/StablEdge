//! `issues.exec_cap.*`：外部任务的执行封顶。读走 `issue_exec_cap_core::get`（先按需补拉 UB 关系快照），
//! 写走同一 core；「允许执行」放宽权限，要带 `confirm: true`。

use serde_json::Value;

use super::params::{names, require_confirm, required, to_json, token};
use crate::commands::issue_exec_cap_core as core;
use crate::state::AppState;
use crate::tui_bridge::protocol::issues::methods;
use crate::tui_bridge::protocol::{BridgeError, BridgeResult};

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    let cap = match method {
        methods::ISSUES_EXEC_CAP_GET => {
            core::get(state, required(params, names::ISSUE_ID)?).await?
        }
        methods::ISSUES_EXEC_CAP_RELEASE => {
            let issue_id = release_params(params)?;
            core::release(state, &token(state)?, issue_id).await?
        }
        methods::ISSUES_EXEC_CAP_REVOKE => {
            let issue_id = required(params, names::ISSUE_ID)?;
            core::revoke(state, &token(state)?, issue_id).await?
        }
        methods::ISSUES_EXEC_CAP_CLEAR => {
            let issue_id = required(params, names::ISSUE_ID)?;
            core::clear(state, &token(state)?, issue_id).await?
        }
        other => return Err(crate::tui_bridge::manage::unsupported(other)),
    };
    Ok(to_json(&cap))
}

/// `issues.exec_cap.release` 的参数：`issue_id`，要带确认。
pub(super) fn release_params(params: &Value) -> Result<String, BridgeError> {
    let issue_id = required(params, names::ISSUE_ID)?;
    require_confirm(params)?;
    Ok(issue_id)
}
