//! `issues.writeback.*`：回写视图、待处理列表、建草稿、发送、不回写、重试。走 `issue_writeback_core`。

use serde_json::Value;

use super::params::{items, names, required, text, to_json, token};
use crate::commands::issue_writeback_core as core;
use crate::state::AppState;
use crate::tui_bridge::protocol::issues::methods;
use crate::tui_bridge::protocol::BridgeResult;

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    let view = match method {
        methods::ISSUES_WRITEBACK_GET => {
            let issue_id = required(params, names::ISSUE_ID)?;
            core::get(state, issue_id).await?
        }
        methods::ISSUES_WRITEBACK_ATTENTION => return Ok(items(&core::attention(state).await?)),
        methods::ISSUES_WRITEBACK_OPEN => {
            let issue_id = required(params, names::ISSUE_ID)?;
            core::open(state, &token(state)?, issue_id).await?
        }
        methods::ISSUES_WRITEBACK_SEND => {
            let effect_id = required(params, names::EFFECT_ID)?;
            let body = text(params, names::BODY)?;
            core::send(state, &token(state)?, effect_id, body).await?
        }
        methods::ISSUES_WRITEBACK_SKIP => {
            let effect_id = required(params, names::EFFECT_ID)?;
            core::skip(state, &token(state)?, effect_id).await?
        }
        methods::ISSUES_WRITEBACK_RETRY => {
            let effect_id = required(params, names::EFFECT_ID)?;
            core::retry(state, &token(state)?, effect_id).await?
        }
        other => return Err(crate::tui_bridge::manage::unsupported(other)),
    };
    Ok(to_json(&view))
}
