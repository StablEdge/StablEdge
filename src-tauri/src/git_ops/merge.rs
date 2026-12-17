//! 合并到当前分支与冲突处理（§4.8）。
//!
//! - 前置：不在游离 HEAD、没有进行中的操作、工作区干净（或用户选「暂存后合并」）；
//! - 执行 `git merge --no-edit <分支>`，能快进就快进，否则生成合并提交（触发
//!   `pre-merge-commit` / `commit-msg` 钩子，超时与 PATH 同提交）；冲突时停在「合并中」；
//! - 中止只在 `merging` 时提供（`git merge --abort`）：合并前要求干净，不会碰到用户原有改动；
//! - 标记已解决 = `git add -- <path>`；文件里仍有冲突标记时先返回给前端确认，带 `force` 再写入。

use std::io::Read;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;
use crate::git_status::op_state::GitOperation;

use super::auth_env::{combined_lower, has_any, RepoCtx};
use super::branch::is_dirty;
use super::commit_constants as cc;
use super::commit_paths::relative_path;
use super::hook_output::{classify_commit_failure, hooks_present};
use super::stash::{find_auto_stash, GitStashEntry};
use super::switch::{current_branch, stash_push, verify_ref};
use super::sync::unmerged_files;
use super::sync_constants as sc;
use super::{codes, constants as c, identity, op_state};

/// `git_merge` 请求。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitMergeRequest {
    /// 本地分支名，或远程分支短名（如 `origin/release-1.2`）。
    pub branch: String,
    /// 是否为远程分支。
    pub remote: bool,
    /// 工作区有改动时先自动暂存（合并结束后在原分支提示恢复）。
    pub stash_first: bool,
}

/// 合并结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MergeOutcome {
    UpToDate,
    FastForward,
    Merged,
    /// 冲突：仓库进入「合并中」。
    Conflict,
}

/// `git_merge` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitMergeResponse {
    pub outcome: MergeOutcome,
    /// 冲突文件（绝对路径）。
    pub conflicts: Vec<String>,
    /// 本次是否先暂存了改动。
    pub stashed: bool,
    /// 当前分支上可恢复的自动暂存。
    pub restorable_stash: Option<GitStashEntry>,
}

/// `git_merge_abort` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitMergeAbortResponse {
    pub aborted: bool,
}

/// `git_mark_resolved` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitMarkResolvedResponse {
    /// 本次标记为已解决的文件（绝对路径）。
    pub resolved: Vec<String>,
    /// 仍含冲突标记、未标记的文件；用户确认后带 `force` 重发。
    pub with_markers: Vec<String>,
    /// 剩余的冲突文件。
    pub remaining: Vec<String>,
}

async fn head(ctx: &RepoCtx) -> Option<String> {
    let args = [
        sc::ARG_REV_PARSE,
        sc::ARG_VERIFY,
        sc::ARG_QUIET,
        sc::ARG_HEAD,
    ];
    let out = ctx
        .run(
            &args,
            DEFAULT_TIMEOUT,
            codes::MERGE_FAILED,
            sc::ARG_REV_PARSE,
        )
        .await
        .ok()?;
    (out.exit_code == Some(0)).then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// 合并到当前分支。调用方已过运行占用确认、持锁并设置钩子 PATH。
pub(super) async fn merge(
    ctx: &RepoCtx,
    request: &GitMergeRequest,
) -> Result<GitMergeResponse, GitStatusError> {
    op_state::ensure_idle(ctx, "合并").await?;
    let current = current_branch(ctx).await.ok_or_else(|| {
        GitStatusError::new(
            codes::INVALID_REF,
            "当前不在任何分支上（游离 HEAD），不能合并".to_string(),
        )
    })?;
    let prefix = if request.remote {
        sc::REFS_REMOTES_PREFIX
    } else {
        sc::REFS_HEADS_PREFIX
    };
    verify_ref(ctx, &format!("{prefix}{}", request.branch), &request.branch).await?;
    if !request.remote && request.branch == current {
        return Err(GitStatusError::new(
            codes::INVALID_REF,
            "不能把分支合并到它自己".to_string(),
        ));
    }
    identity::require_identity(ctx).await?;
    let mut stashed = false;
    if is_dirty(ctx).await? {
        if !request.stash_first {
            return Err(GitStatusError::new(
                codes::DIRTY_TREE,
                "工作区有未提交的改动，请先提交或暂存".to_string(),
            ));
        }
        stashed = stash_push(ctx, Some(&current)).await?;
    }
    let before = head(ctx).await;
    let args = [cc::ARG_MERGE, sc::ARG_NO_EDIT, request.branch.as_str()];
    let out = ctx
        .run(
            &args,
            cc::COMMIT_TIMEOUT,
            codes::MERGE_FAILED,
            cc::ARG_MERGE,
        )
        .await?;
    let restorable_stash = if stashed {
        find_auto_stash(ctx, &current).await
    } else {
        None
    };
    let text = combined_lower(&out);
    if out.exit_code != Some(0) {
        let conflicts = unmerged_files(ctx).await;
        if !conflicts.is_empty() {
            return Ok(GitMergeResponse {
                outcome: MergeOutcome::Conflict,
                conflicts,
                stashed,
                restorable_stash,
            });
        }
        if has_any(&text, cc::MARK_NOT_SOMETHING_TO_MERGE) {
            return Err(GitStatusError::new(
                codes::INVALID_REF,
                format!("分支不存在: {}", request.branch),
            ));
        }
        let error = classify_commit_failure(&out, hooks_present(ctx).await);
        let code = if error.code == codes::COMMIT_FAILED {
            codes::MERGE_FAILED
        } else {
            error.code
        };
        return Err(GitStatusError::new(code, error.message));
    }
    let outcome = if has_any(&text, cc::MARK_ALREADY_UP_TO_DATE) || head(ctx).await == before {
        MergeOutcome::UpToDate
    } else if has_any(&text, cc::MARK_FAST_FORWARD) {
        MergeOutcome::FastForward
    } else {
        MergeOutcome::Merged
    };
    Ok(GitMergeResponse {
        outcome,
        conflicts: Vec::new(),
        stashed,
        restorable_stash,
    })
}

/// 中止合并（仅 `merging`），回到合并前。
pub(super) async fn abort(ctx: &RepoCtx) -> Result<GitMergeAbortResponse, GitStatusError> {
    op_state::ensure_operation(ctx, GitOperation::Merging, "中止合并").await?;
    ctx.run_ok(
        &[cc::ARG_MERGE, cc::ARG_ABORT],
        c::LOCAL_WRITE_TIMEOUT,
        codes::MERGE_FAILED,
        cc::ARG_MERGE,
    )
    .await?;
    Ok(GitMergeAbortResponse { aborted: true })
}

/// 文件里是否还有行首的冲突标记（只读前 `CONFLICT_SCAN_MAX_BYTES`）。
pub(super) fn has_conflict_markers(path: &std::path::Path) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let mut bytes = Vec::new();
    if file
        .take(cc::CONFLICT_SCAN_MAX_BYTES)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return false;
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut started = false;
    for line in text.lines() {
        if line.starts_with(cc::CONFLICT_START) {
            started = true;
        } else if started && line.starts_with(cc::CONFLICT_END) {
            return true;
        }
    }
    false
}

/// 标记已解决（`git add -- <paths>`）。只接受当前确实处于冲突的文件。
pub(super) async fn mark_resolved(
    ctx: &RepoCtx,
    paths: &[String],
    force: bool,
) -> Result<GitMarkResolvedResponse, GitStatusError> {
    let conflicts = unmerged_files(ctx).await;
    let mut targets = Vec::new();
    let mut with_markers = Vec::new();
    for path in paths {
        let rel = relative_path(&ctx.root, path)?;
        let Some(abs) = conflicts
            .iter()
            .find(|c| relative_path(&ctx.root, c).ok().as_deref() == Some(rel.as_str()))
        else {
            continue;
        };
        if !force && has_conflict_markers(std::path::Path::new(abs)) {
            with_markers.push(abs.clone());
        } else {
            targets.push((abs.clone(), rel));
        }
    }
    if !targets.is_empty() {
        let mut args = vec![c::ARG_ADD, cc::ARG_END_OF_OPTIONS];
        args.extend(targets.iter().map(|(_, rel)| rel.as_str()));
        ctx.run_ok(&args, DEFAULT_TIMEOUT, codes::MERGE_FAILED, c::ARG_ADD)
            .await?;
    }
    Ok(GitMarkResolvedResponse {
        resolved: targets.into_iter().map(|(abs, _)| abs).collect(),
        with_markers,
        remaining: unmerged_files(ctx).await,
    })
}
