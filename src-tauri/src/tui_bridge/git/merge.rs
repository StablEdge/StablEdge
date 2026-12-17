//! 合并与冲突（能力 `git.merge`）：合并、中止合并、标记已解决；以及删除暂存（能力 `git.write`）。
//!
//! 合并、中止合并、删除暂存要 `confirm: true`（分派前由 [`super::precheck`] 核对，没带就什么都不做）；合并与中止合并还过占用门控
//! （`confirmed`），被拦下时错误对象附 `units`。

use serde_json::Value;

use super::{confirmed, done, flag, parsed, reply, text, write_target};
use crate::commands::git_core;
use crate::state::AppState;
use crate::tui_bridge::protocol::git::fields;
use crate::tui_bridge::protocol::BridgeResult;

pub(super) async fn merge(state: &AppState, params: &Value) -> BridgeResult {
    let request = parsed(params, fields::REQUEST)?;
    let target = write_target(state, params).await?;
    let result = git_core::merge(
        state,
        &target.roots,
        target.root.clone(),
        request,
        confirmed(params),
    )
    .await;
    reply(state, &target, result).await
}

pub(super) async fn merge_abort(state: &AppState, params: &Value) -> BridgeResult {
    let target = write_target(state, params).await?;
    let result =
        git_core::merge_abort(state, &target.roots, target.root.clone(), confirmed(params)).await;
    reply(state, &target, result).await
}

/// `force` 沿用图形版语义：仍含冲突标记的文件要 `force: true` 才写入。
pub(super) async fn mark_resolved(state: &AppState, params: &Value) -> BridgeResult {
    let paths = parsed(params, fields::PATHS)?;
    let target = write_target(state, params).await?;
    let force = flag(params, fields::FORCE);
    done(git_core::mark_resolved(&target.roots, target.root, paths, force).await)
}

pub(super) async fn stash_drop(state: &AppState, params: &Value) -> BridgeResult {
    let commit = text(params, fields::COMMIT)?;
    let target = write_target(state, params).await?;
    done(git_core::stash_drop(&target.roots, target.root, commit).await)
}
