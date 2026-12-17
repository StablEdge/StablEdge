//! `issues.*`（回写、执行封顶以外）：列表、收件箱、详情、进度、派出记录、审计待上传数，以及新建、回复、
//! 验收、停止、越档决定、删除、恢复、私密。读走 `issue_view_core`，写走 `issue_todo_core`；新建复用
//! `issue_store::host::create`（要在宿主里新开执行对话，依赖整份 `AppState`）。

use serde_json::Value;

use super::params::{
    host_error, items, names, optional, optional_bool, require_confirm, required, required_bool,
    required_dto, text, to_json, token,
};
use crate::commands::issue_store::host as issue_host;
use crate::commands::{issue_todo_core as todo, issue_view_core as view};
use crate::issues::model::IssueCreateInput;
use crate::state::AppState;
use crate::tui_bridge::protocol::issues::{codes, keys, methods};
use crate::tui_bridge::protocol::{BridgeError, BridgeResult};

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::ISSUES_LIST => {
            let open_only = optional_bool(params, names::OPEN_ONLY)?;
            Ok(items(&view::list(state, open_only).await?))
        }
        methods::ISSUES_INBOX => Ok(to_json(&view::inbox(state).await?)),
        methods::ISSUES_GET => {
            let id = required(params, names::ID)?;
            Ok(to_json(&view::detail(state, id).await?))
        }
        methods::ISSUES_PROGRESS => {
            let issue_id = required(params, names::ISSUE_ID)?;
            Ok(to_json(&view::progress(state, issue_id).await?))
        }
        methods::ISSUES_DISPATCH_RECORDS => {
            let issue_id = optional(params, names::ISSUE_ID);
            Ok(items(&view::dispatch_records(state, issue_id).await?))
        }
        methods::ISSUES_EXT_AUDIT_PENDING_COUNT => {
            Ok(to_json(&view::ext_audit_pending(state).await?))
        }
        _ => write(state, method, params).await,
    }
}

/// 写操作：先校验参数与确认，再签令牌（参数错、缺确认时什么都不做）。
async fn write(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    let record = match method {
        methods::ISSUES_CREATE => {
            let input: IssueCreateInput = required_dto(params, names::INPUT)?;
            issue_host::create(state, input, &token(state)?).await
        }
        methods::ISSUES_REPLY => {
            let id = required(params, names::ID)?;
            let reply = required(params, names::TEXT)?;
            todo::reply(state, &token(state)?, id, reply).await
        }
        methods::ISSUES_REVIEW => {
            let id = required(params, names::ID)?;
            let accept = required_bool(params, names::ACCEPT)?;
            let reason = text(params, names::REASON)?;
            todo::review(state, &token(state)?, id, accept, reason).await
        }
        methods::ISSUES_STOP => {
            let (id, reason) = stop_params(params)?;
            todo::stop(state, &token(state)?, id, reason).await
        }
        methods::ISSUES_ESCALATION_DECIDE => {
            let id = deny_params(params)?;
            todo::escalation_deny(state, &token(state)?, id).await
        }
        methods::ISSUES_DELETE => {
            let id = delete_params(params)?;
            todo::delete(state, &token(state)?, id).await
        }
        methods::ISSUES_RESTORE => {
            let id = required(params, names::ID)?;
            todo::restore(state, &token(state)?, id).await
        }
        methods::ISSUES_SET_PRIVATE => {
            let id = required(params, names::ID)?;
            let is_private = required_bool(params, names::IS_PRIVATE)?;
            todo::set_private(state, &token(state)?, id, is_private).await
        }
        other => return Err(crate::tui_bridge::manage::unsupported(other)),
    };
    record.map(|record| to_json(&record)).map_err(host_error)
}

/// `issues.stop` 的参数：`(id, reason)`，要带确认。
pub(super) fn stop_params(params: &Value) -> Result<(String, String), BridgeError> {
    let id = required(params, names::ID)?;
    let reason = text(params, names::REASON)?;
    require_confirm(params)?;
    Ok((id, reason))
}

/// `issues.escalation.decide` 的参数：`id`。桥只能驳回（Q196）：`approve: true` 一律拒，宿主什么都不做，
/// 批准只走图形版的宿主命令（`commands::issue_store`）。
pub(super) fn deny_params(params: &Value) -> Result<String, BridgeError> {
    let id = required(params, names::ID)?;
    if required_bool(params, names::APPROVE)? {
        return Err(crate::tui_bridge::text::localized(
            codes::ESCALATION_APPROVE_HOST_ONLY,
            keys::ESCALATION_APPROVE_HOST_ONLY,
            &[],
        ));
    }
    Ok(id)
}

/// `issues.delete` 的参数：`id`，要带确认。
pub(super) fn delete_params(params: &Value) -> Result<String, BridgeError> {
    let id = required(params, names::ID)?;
    require_confirm(params)?;
    Ok(id)
}
