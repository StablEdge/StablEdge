//! 分叉对话 `threads.fork`（方案 C N2，`threads_manage` 的子模块）。
//!
//! 主体在 `commands::storage::thread_fork_host`（与手机随行共用，照图形版侧栏「分叉」）：判拒、取最后一个
//! 已结束的 Agent 回答作分叉点、写库并继承访问范围与安全档。这里管两步确认（同删除）、原因文案、
//! 生成新对话 id，以及沿用原对话的模型（经终端模型目录校验，同 `thread.model.set`）。
//! 新对话的推送由写库主体发（`thread_forked` → `threads_changed {created}`）。

use serde_json::{json, Value};

use super::{
    confirm_card, ensure_scope_idle, is_running, names, not_found, streaming_turn_id, text_keys,
    PARAM_CONFIRM, PARAM_THREAD_ID,
};
use crate::commands::storage::thread_fork_host::{
    self as host_fork, ForkFailure, ForkRefusal, ForkSource,
};
use crate::commands::storage::{thread_manage, ThreadInfo};
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;
use crate::tui_bridge::threads::validate_thread_id;
use crate::tui_bridge::LOG_TARGET;

const PARAM_WORKTREE: &str = "worktree";
/// 确认码附带的分叉选项、拒绝码附带的原因名。
const FIELD_FORK: &str = "fork";
const FIELD_REASON: &str = "reason";

/// 拒绝原因的文案键（`tui.json` 的 `bridge.forkRefused` 组）。
fn refusal_key(refusal: ForkRefusal) -> &'static str {
    match refusal {
        ForkRefusal::Channel => "tui:bridge.forkRefused.channel",
        ForkRefusal::Task => "tui:bridge.forkRefused.task",
        ForkRefusal::Streaming => "tui:bridge.forkRefused.streaming",
        ForkRefusal::ActivePlan => "tui:bridge.forkRefused.activePlan",
        ForkRefusal::NoAnchor => "tui:bridge.forkRefused.noAnchor",
        ForkRefusal::WorktreeNeedsProject => "tui:bridge.forkRefused.worktreeNeedsProject",
        ForkRefusal::ScopeInheritFailed => "tui:bridge.forkRefused.scopeInheritFailed",
    }
}

fn refused(refusal: ForkRefusal) -> BridgeError {
    localized(names::codes::FORK_REFUSED, refusal_key(refusal), &[])
        .with_field(FIELD_REASON, refusal.name())
}

/// 没带 `confirm` 时的应答：对话概要之外再说能不能在独立工作树里分叉（只有项目对话能）。
fn confirm_required(info: &ThreadInfo, busy: bool) -> BridgeError {
    confirm_card(info, busy, text_keys::FORK_CONFIRM).with_field(
        FIELD_FORK,
        json!({ "worktree_available": info.workspace_uuid.is_some() }),
    )
}

pub(super) async fn fork(params: &Value) -> BridgeResult {
    let id = validate_thread_id(required_str(params, PARAM_THREAD_ID)?)?;
    let worktree = params.get(PARAM_WORKTREE).and_then(Value::as_bool) == Some(true);
    let state = crate::host::app_state();
    let info = thread_manage::thread_info(state, id)
        .await?
        .ok_or_else(not_found)?;
    let segments = thread_manage::load_segments(state, id).await?;
    let streaming = streaming_turn_id(state, id).await;
    let source = ForkSource {
        parent: &info,
        mode: crate::tui_bridge::mode::mode_name(info.mode_signature.as_deref()),
        segments: &segments,
        streaming_turn: streaming.as_deref(),
    };
    // 先判拒再要确认：不能分叉的对话不弹卡。
    let anchor = host_fork::whole_anchor(&source, worktree).map_err(refused)?;
    if params.get(PARAM_CONFIRM).and_then(Value::as_bool) != Some(true) {
        return Err(confirm_required(&info, is_running(state, id).await));
    }
    ensure_scope_idle(state)?;
    let child_id = crate::tui_bridge::threads::new_thread_id();
    let child = host_fork::fork(state, &info, child_id, anchor, worktree)
        .await
        .map_err(|failure| match failure {
            ForkFailure::Refused(refusal) => refused(refusal),
            ForkFailure::Host(error) => BridgeError::from(error),
        })?;
    carry_model(&info.id, &child.id).await;
    Ok(json!({
        "id": child.id,
        "parent_id": info.id,
        "title": child.title,
        "workspace_uuid": child.workspace_uuid,
        "worktree": worktree,
    }))
}

/// 新对话沿用原对话的模型与档位（同图形版 `openForkedThread` 的 `ensureThreadPinned`）；失败只记日志，
/// 新对话按默认模型。
async fn carry_model(parent: &str, child: &str) {
    let current = match crate::tui_bridge::models::list(&json!({ "thread_id": parent })).await {
        Ok(current) => current,
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "tui fork: parent model unknown");
            return;
        }
    };
    let Some(model) = current.get("current").and_then(Value::as_str) else {
        return;
    };
    let mut params = json!({ "thread_id": child, "model": model });
    if let Some(effort) = current.get("current_effort").and_then(Value::as_str) {
        params["effort"] = Value::from(effort);
    }
    if let Err(error) = crate::tui_bridge::models::set_model(&params).await {
        tracing::warn!(target: LOG_TARGET, code = %error.code, "tui fork: model not carried over");
    }
}

#[cfg(test)]
#[path = "threads_fork_tests.rs"]
mod tests;
