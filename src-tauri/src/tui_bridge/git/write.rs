//! 写侧：启用版本管理、切换分支、恢复暂存、fetch、pull、提交、取消、推送、身份写入、远端与推送地址。
//!
//! 都先核对账号作用域（[`write_target`]，不持锁）；切换、恢复暂存、拉取带 `confirmed`，被占用拦下时
//! 错误对象附 `units`（[`reply`]）。移除推送地址要 `confirm: true`（[`super::precheck`]）。

use serde_json::Value;

use super::{confirmed, done, parsed, parsed_opt, reply, text, write_target};
use crate::commands::git_core;
use crate::state::AppState;
use crate::tui_bridge::protocol::git::fields;
use crate::tui_bridge::protocol::{optional_str, BridgeResult};

pub(super) async fn ensure_repo(state: &AppState, params: &Value) -> BridgeResult {
    let identity = parsed_opt(params, fields::IDENTITY)?;
    let target = write_target(state, params).await?;
    done(git_core::ensure_repo(state, &target.roots, target.root, identity).await)
}

pub(super) async fn switch(state: &AppState, params: &Value) -> BridgeResult {
    let request = parsed(params, fields::REQUEST)?;
    let target = write_target(state, params).await?;
    let result = git_core::switch_branch(
        state,
        &target.roots,
        target.root.clone(),
        request,
        confirmed(params),
    )
    .await;
    reply(state, &target, result).await
}

pub(super) async fn stash_restore(state: &AppState, params: &Value) -> BridgeResult {
    let commit = text(params, fields::COMMIT)?;
    let target = write_target(state, params).await?;
    let result = git_core::stash_restore(
        state,
        &target.roots,
        target.root.clone(),
        commit,
        confirmed(params),
    )
    .await;
    reply(state, &target, result).await
}

pub(super) async fn fetch(state: &AppState, params: &Value) -> BridgeResult {
    let remote = optional_str(params, fields::REMOTE).map(str::to_owned);
    let target = write_target(state, params).await?;
    done(git_core::fetch(&target.roots, target.root, remote).await)
}

pub(super) async fn pull(state: &AppState, params: &Value) -> BridgeResult {
    let mode = parsed(params, fields::MODE)?;
    let target = write_target(state, params).await?;
    let result = git_core::pull(
        state,
        &target.roots,
        target.root.clone(),
        mode,
        confirmed(params),
    )
    .await;
    reply(state, &target, result).await
}

pub(super) async fn commit(state: &AppState, params: &Value) -> BridgeResult {
    let request = parsed(params, fields::REQUEST)?;
    let target = write_target(state, params).await?;
    done(git_core::commit(&target.roots, target.root, request).await)
}

/// `git.cancel`：只是让正在跑的那一步停下，不算写，不核对作用域（换账号时也要能停）。
pub(super) async fn cancel(state: &AppState, params: &Value) -> BridgeResult {
    let target = super::target(state, params).await?;
    done(git_core::cancel(&target.roots, target.root))
}

pub(super) async fn push(state: &AppState, params: &Value) -> BridgeResult {
    let request = parsed(params, fields::REQUEST)?;
    let target = write_target(state, params).await?;
    done(git_core::push(&target.roots, target.root, request).await)
}

pub(super) async fn push_all(state: &AppState, params: &Value) -> BridgeResult {
    let target = write_target(state, params).await?;
    done(git_core::push_all(&target.roots, target.root).await)
}

pub(super) async fn identity_set(state: &AppState, params: &Value) -> BridgeResult {
    let identity = parsed(params, fields::REQUEST)?;
    let target = write_target(state, params).await?;
    done(git_core::identity_set(&target.roots, target.root, identity).await)
}

pub(super) async fn remote_add(state: &AppState, params: &Value) -> BridgeResult {
    let name = text(params, fields::NAME)?;
    let url = text(params, fields::URL)?;
    let target = write_target(state, params).await?;
    done(git_core::remote_add(&target.roots, target.root, name, url).await)
}

pub(super) async fn push_url_add(state: &AppState, params: &Value) -> BridgeResult {
    let remote = text(params, fields::REMOTE)?;
    let url = text(params, fields::URL)?;
    let target = write_target(state, params).await?;
    done(git_core::push_url_add(&target.roots, target.root, remote, url).await)
}

pub(super) async fn push_url_remove(state: &AppState, params: &Value) -> BridgeResult {
    let remote = text(params, fields::REMOTE)?;
    let url = text(params, fields::URL)?;
    let target = write_target(state, params).await?;
    done(git_core::push_url_remove(&target.roots, target.root, remote, url).await)
}
