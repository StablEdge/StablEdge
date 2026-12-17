//! 切换 / 新建分支，以及「暂存后切换」的自动 stash 与恢复。
//!
//! 安全约束：
//! - 分支名先拒绝 `-` 开头，再经 `git check-ref-format --branch` 校验；
//! - 从不丢弃改动：`carry` 交给 git 判断，冲突时原样拒绝；`stash` 失败时立即还原；
//! - 自动暂存信息带原分支名，切回原分支时返回可恢复的暂存供用户确认。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;

use super::auth_env::{combined_lower, has_any, RepoCtx};
use super::branch::is_dirty;
use super::codes;
use super::constants::LOCAL_WRITE_TIMEOUT;
use super::stash::{find_auto_stash, GitStashEntry};
use super::sync_constants as sc;

/// 有未提交改动时的处理方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DirtyStrategy {
    /// 带着改动切换（git 发现冲突会拒绝）。
    Carry,
    /// 先 `stash push -u`，再切换。
    Stash,
}

/// `git_switch_branch` 请求。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SwitchBranchRequest {
    /// 目标本地分支名（新建时为新分支名）。
    pub branch: String,
    /// 是否新建分支（基于当前 HEAD，或基于 `track`）。
    pub create: bool,
    /// 从远程分支新建并跟踪，如 `origin/release-1.2`；需同时 `create = true`。
    pub track: Option<String>,
    pub dirty_strategy: DirtyStrategy,
}

/// `git_switch_branch` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SwitchBranchResponse {
    pub branch: String,
    /// 本次是否把改动暂存起来了。
    pub stashed: bool,
    /// 目标分支上有之前自动暂存的改动，可提示用户恢复。
    pub restorable_stash: Option<GitStashEntry>,
}

pub(super) async fn switch_branch(
    ctx: &RepoCtx,
    request: &SwitchBranchRequest,
) -> Result<SwitchBranchResponse, GitStatusError> {
    validate_branch_name(ctx, &request.branch).await?;
    if let Some(track) = &request.track {
        verify_ref(ctx, &format!("{}{track}", sc::REFS_REMOTES_PREFIX), track).await?;
    } else if !request.create {
        let local = format!("{}{}", sc::REFS_HEADS_PREFIX, request.branch);
        verify_ref(ctx, &local, &request.branch).await?;
    }

    let current = current_branch(ctx).await;
    if !request.create && current.as_deref() == Some(request.branch.as_str()) {
        return Ok(SwitchBranchResponse {
            branch: request.branch.clone(),
            stashed: false,
            restorable_stash: None,
        });
    }

    let stashed = request.dirty_strategy == DirtyStrategy::Stash
        && is_dirty(ctx).await?
        && stash_push(ctx, current.as_deref()).await?;

    let args = switch_args(request);
    let out = ctx
        .run(
            &args,
            LOCAL_WRITE_TIMEOUT,
            codes::SWITCH_FAILED,
            sc::ARG_SWITCH,
        )
        .await;
    let failure = match out {
        Ok(out) if out.exit_code == Some(0) => None,
        Ok(out) => Some(classify_switch_failure(&out)),
        Err(e) => Some(e),
    };
    if let Some(error) = failure {
        if stashed {
            restore_after_failed_switch(ctx).await;
        }
        return Err(error);
    }

    Ok(SwitchBranchResponse {
        branch: request.branch.clone(),
        stashed,
        restorable_stash: find_auto_stash(ctx, &request.branch).await,
    })
}

fn switch_args(request: &SwitchBranchRequest) -> Vec<&str> {
    match (&request.track, request.create) {
        (Some(track), _) => vec![
            sc::ARG_SWITCH,
            sc::ARG_CREATE,
            request.branch.as_str(),
            sc::ARG_TRACK,
            track.as_str(),
        ],
        (None, true) => vec![sc::ARG_SWITCH, sc::ARG_CREATE, request.branch.as_str()],
        (None, false) => vec![sc::ARG_SWITCH, sc::ARG_NO_GUESS, request.branch.as_str()],
    }
}

fn classify_switch_failure(out: &crate::git_status::exec::GitOutput) -> GitStatusError {
    let text = combined_lower(out);
    let preview = crate::git_status::exec::stderr_preview(&out.stderr);
    if has_any(&text, sc::MARK_BRANCH_IN_USE) {
        return GitStatusError::new(codes::BRANCH_IN_USE, preview);
    }
    if has_any(&text, sc::MARK_WOULD_OVERWRITE) {
        return GitStatusError::new(codes::SWITCH_BLOCKED, preview);
    }
    GitStatusError::new(codes::SWITCH_FAILED, preview)
}

/// 拒绝 `-` 开头（防选项注入），再交给 git 校验分支名合法性。
pub(super) async fn validate_branch_name(ctx: &RepoCtx, name: &str) -> Result<(), GitStatusError> {
    let invalid = || GitStatusError::new(codes::INVALID_REF, format!("分支名不合法: {name}"));
    if name.trim().is_empty() || name.starts_with('-') {
        return Err(invalid());
    }
    let args = [sc::ARG_CHECK_REF_FORMAT, sc::ARG_BRANCH_FLAG, name];
    let out = ctx
        .run(
            &args,
            DEFAULT_TIMEOUT,
            codes::INVALID_REF,
            sc::ARG_CHECK_REF_FORMAT,
        )
        .await?;
    if out.exit_code == Some(0) {
        Ok(())
    } else {
        Err(invalid())
    }
}

pub(super) async fn verify_ref(
    ctx: &RepoCtx,
    full_ref: &str,
    shown: &str,
) -> Result<(), GitStatusError> {
    if shown.starts_with('-') {
        return Err(GitStatusError::new(
            codes::INVALID_REF,
            format!("引用不合法: {shown}"),
        ));
    }
    let args = [sc::ARG_REV_PARSE, sc::ARG_VERIFY, sc::ARG_QUIET, full_ref];
    let out = ctx
        .run(
            &args,
            DEFAULT_TIMEOUT,
            codes::INVALID_REF,
            sc::ARG_REV_PARSE,
        )
        .await?;
    if out.exit_code == Some(0) {
        Ok(())
    } else {
        Err(GitStatusError::new(
            codes::INVALID_REF,
            format!("分支不存在: {shown}"),
        ))
    }
}

pub(super) async fn current_branch(ctx: &RepoCtx) -> Option<String> {
    let args = [sc::ARG_BRANCH, sc::ARG_SHOW_CURRENT];
    let out = ctx
        .run(&args, DEFAULT_TIMEOUT, codes::SWITCH_FAILED, sc::ARG_BRANCH)
        .await
        .ok()?;
    let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.exit_code == Some(0) && !name.is_empty()).then_some(name)
}

/// 自动暂存（含未跟踪文件）。返回是否真的产生了暂存。
pub(super) async fn stash_push(
    ctx: &RepoCtx,
    current: Option<&str>,
) -> Result<bool, GitStatusError> {
    let message = format!(
        "{}{}",
        sc::AUTO_STASH_PREFIX,
        current.unwrap_or(sc::ARG_HEAD)
    );
    let args = [
        sc::ARG_STASH,
        sc::ARG_PUSH,
        sc::ARG_INCLUDE_UNTRACKED,
        sc::ARG_MESSAGE,
        message.as_str(),
    ];
    let before = stash_top(ctx).await;
    ctx.run_ok(
        &args,
        LOCAL_WRITE_TIMEOUT,
        codes::STASH_FAILED,
        sc::ARG_STASH,
    )
    .await?;
    // 没有可暂存的内容时 git 以 0 退出但不产生暂存；以栈顶是否变化为准。
    let after = stash_top(ctx).await;
    Ok(after.is_some() && after != before)
}

async fn stash_top(ctx: &RepoCtx) -> Option<String> {
    let args = [
        sc::ARG_REV_PARSE,
        sc::ARG_VERIFY,
        sc::ARG_QUIET,
        sc::REFS_STASH,
    ];
    let out = ctx
        .run(
            &args,
            DEFAULT_TIMEOUT,
            codes::STASH_FAILED,
            sc::ARG_REV_PARSE,
        )
        .await
        .ok()?;
    let hash = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.exit_code == Some(0) && !hash.is_empty()).then_some(hash)
}

/// 切换失败后把刚才的暂存放回去，避免用户的改动「消失」在 stash 里。
async fn restore_after_failed_switch(ctx: &RepoCtx) {
    let args = [sc::ARG_STASH, sc::ARG_POP];
    if let Err(e) = ctx
        .run_ok(
            &args,
            LOCAL_WRITE_TIMEOUT,
            codes::STASH_FAILED,
            sc::ARG_STASH,
        )
        .await
    {
        tracing::warn!(target: "git_ops", "切换失败后恢复自动暂存失败: {}", e.message);
    }
}
