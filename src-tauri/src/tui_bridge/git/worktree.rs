//! 运行占用与分支工作树（能力 `git.worktree`）：`git.activity`、`git.worktree.*`。
//!
//! 关闭工作树、移出对话要 `confirm: true`（[`super::precheck`]）；关闭、绑定、移出过占用门控（`confirmed`），被拦下时
//! 错误对象附 `units`。

use serde_json::{json, Value};

use super::{confirmed, done, parsed, reply, target, text, write_target};
use crate::commands::git_parallel_core;
use crate::state::AppState;
use crate::tui_bridge::protocol::git::fields;
use crate::tui_bridge::protocol::BridgeResult;

pub(super) async fn activity(state: &AppState, params: &Value) -> BridgeResult {
    let target = target(state, params).await?;
    done(git_parallel_core::activity(state, &target.roots, target.root).await)
}

pub(super) async fn list(state: &AppState, params: &Value) -> BridgeResult {
    let target = target(state, params).await?;
    done(git_parallel_core::worktree_list(state, &target.roots, target.root).await)
}

pub(super) async fn open(state: &AppState, params: &Value) -> BridgeResult {
    let request = parsed(params, fields::REQUEST)?;
    let target = write_target(state, params).await?;
    done(git_parallel_core::worktree_open(state, &target.roots, target.root, request).await)
}

pub(super) async fn close(state: &AppState, params: &Value) -> BridgeResult {
    let id = text(params, fields::ID)?;
    let target = write_target(state, params).await?;
    let result = git_parallel_core::worktree_close(
        state,
        &target.roots,
        target.root.clone(),
        id,
        confirmed(params),
    )
    .await;
    reply(state, &target, result).await
}

pub(super) async fn bind(state: &AppState, params: &Value) -> BridgeResult {
    let id = text(params, fields::ID)?;
    let thread_id = text(params, fields::THREAD_ID)?;
    let target = write_target(state, params).await?;
    let result = git_parallel_core::worktree_bind(
        state,
        &target.roots,
        target.root.clone(),
        id,
        thread_id,
        confirmed(params),
    )
    .await;
    reply(state, &target, result).await
}

pub(super) async fn unbind(state: &AppState, params: &Value) -> BridgeResult {
    let thread_id = text(params, fields::THREAD_ID)?;
    let target = write_target(state, params).await?;
    let result = git_parallel_core::worktree_unbind(
        state,
        &target.roots,
        target.root.clone(),
        thread_id,
        confirmed(params),
    )
    .await
    .map(|unbound| json!({ fields::UNBOUND: unbound }));
    reply(state, &target, result).await
}
