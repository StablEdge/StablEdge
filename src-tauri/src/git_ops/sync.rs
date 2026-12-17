//! fetch / pull。
//!
//! - 只在用户主动触发时联网（不做后台定时 fetch）；
//! - 拉取默认 `--ff-only`，不能快进时返回 [`codes::PULL_NOT_FF`] 由用户选择合并；
//!   始终显式 `--no-rebase`，不受用户 `pull.rebase` 配置影响，不改写本地提交；
//! - 合并冲突不算错误：返回冲突文件列表，在编辑器里解决。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;
use crate::git_status::remotes::{load_tracking, GitTracking};

use super::auth_env::{classify_failure, combined_lower, has_any, RepoCtx};
use super::codes;
use super::constants::NETWORK_TIMEOUT;
use super::switch::current_branch;
use super::sync_constants as sc;

/// 拉取方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PullMode {
    /// 只允许快进。
    FfOnly,
    /// 允许生成合并提交。
    Merge,
}

/// 拉取结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PullOutcome {
    UpToDate,
    Updated,
    /// 合并产生冲突，需在编辑器中解决。
    Conflict,
}

/// `git_fetch` 响应：刷新后的跟踪状态。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitFetchResponse {
    pub tracking: GitTracking,
}

/// `git_pull` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPullResponse {
    pub outcome: PullOutcome,
    /// 冲突文件（绝对路径）。
    pub conflicts: Vec<String>,
    pub tracking: GitTracking,
}

pub(super) async fn fetch(
    ctx: &mut RepoCtx,
    remote: Option<&str>,
) -> Result<GitFetchResponse, GitStatusError> {
    let branch = current_branch(ctx).await;
    let target = match remote {
        Some(name) => Some(validate_remote(ctx, name).await?),
        None => upstream_remote(ctx, branch.as_deref()).await,
    };
    ctx.enable_network().await;
    let args: Vec<&str> = match target.as_deref() {
        Some(name) => vec![sc::ARG_FETCH, sc::ARG_PRUNE, name],
        None => vec![sc::ARG_FETCH, sc::ARG_ALL, sc::ARG_PRUNE],
    };
    ctx.run_ok(&args, NETWORK_TIMEOUT, codes::SYNC_FAILED, sc::ARG_FETCH)
        .await?;
    Ok(GitFetchResponse {
        tracking: tracking(ctx, branch.as_deref()).await,
    })
}

pub(super) async fn pull(
    ctx: &mut RepoCtx,
    mode: PullMode,
) -> Result<GitPullResponse, GitStatusError> {
    let branch = current_branch(ctx).await.ok_or_else(|| {
        GitStatusError::new(
            codes::NO_UPSTREAM,
            "当前不在任何分支上（游离 HEAD）".to_string(),
        )
    })?;
    if tracking(ctx, Some(&branch)).await.upstream.is_none() {
        return Err(GitStatusError::new(
            codes::NO_UPSTREAM,
            format!("分支 {branch} 没有设置上游"),
        ));
    }
    let before = head(ctx).await;
    ctx.enable_network().await;
    let args = match mode {
        PullMode::FfOnly => [sc::ARG_PULL, sc::ARG_NO_REBASE, sc::ARG_FF_ONLY],
        PullMode::Merge => [sc::ARG_PULL, sc::ARG_NO_REBASE, sc::ARG_NO_EDIT],
    };
    let out = ctx
        .run(&args, NETWORK_TIMEOUT, codes::SYNC_FAILED, sc::ARG_PULL)
        .await?;
    if out.exit_code != Some(0) {
        let conflicts = if has_any(&combined_lower(&out), sc::MARK_CONFLICT) {
            unmerged_files(ctx).await
        } else {
            Vec::new()
        };
        if conflicts.is_empty() {
            return Err(classify_pull_failure(&out));
        }
        return Ok(GitPullResponse {
            outcome: PullOutcome::Conflict,
            conflicts,
            tracking: tracking(ctx, Some(&branch)).await,
        });
    }
    let outcome = if head(ctx).await == before {
        PullOutcome::UpToDate
    } else {
        PullOutcome::Updated
    };
    Ok(GitPullResponse {
        outcome,
        conflicts: Vec::new(),
        tracking: tracking(ctx, Some(&branch)).await,
    })
}

fn classify_pull_failure(out: &crate::git_status::exec::GitOutput) -> GitStatusError {
    let text = combined_lower(out);
    let preview = crate::git_status::exec::stderr_preview(&out.stderr);
    if has_any(&text, sc::MARK_NOT_FF) {
        return GitStatusError::new(codes::PULL_NOT_FF, preview);
    }
    if has_any(&text, sc::MARK_WOULD_OVERWRITE) {
        return GitStatusError::new(codes::PULL_BLOCKED, preview);
    }
    if has_any(&text, sc::MARK_NO_UPSTREAM) {
        return GitStatusError::new(codes::NO_UPSTREAM, preview);
    }
    classify_failure(out, codes::SYNC_FAILED, sc::ARG_PULL)
}

async fn tracking(ctx: &RepoCtx, branch: Option<&str>) -> GitTracking {
    load_tracking(&ctx.root, &ctx.env_pairs(), branch).await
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
            codes::SYNC_FAILED,
            sc::ARG_REV_PARSE,
        )
        .await
        .ok()?;
    (out.exit_code == Some(0)).then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// 只接受已配置的远端名（防止把任意 URL / 选项塞进 fetch）。
async fn validate_remote(ctx: &RepoCtx, name: &str) -> Result<String, GitStatusError> {
    let out = ctx
        .run_ok(
            &[sc::ARG_REMOTE],
            DEFAULT_TIMEOUT,
            codes::SYNC_FAILED,
            sc::ARG_REMOTE,
        )
        .await?;
    let known = String::from_utf8_lossy(&out.stdout)
        .lines()
        .any(|line| line.trim() == name);
    if known {
        Ok(name.to_string())
    } else {
        Err(GitStatusError::new(
            codes::INVALID_REF,
            format!("远端不存在: {name}"),
        ))
    }
}

async fn upstream_remote(ctx: &RepoCtx, branch: Option<&str>) -> Option<String> {
    let reference = format!("{}{}", sc::REFS_HEADS_PREFIX, branch?);
    let args = [
        sc::ARG_FOR_EACH_REF,
        sc::UPSTREAM_REMOTE_FORMAT,
        reference.as_str(),
    ];
    let out = ctx
        .run(
            &args,
            DEFAULT_TIMEOUT,
            codes::SYNC_FAILED,
            sc::ARG_FOR_EACH_REF,
        )
        .await
        .ok()?;
    let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.exit_code == Some(0) && !name.is_empty()).then_some(name)
}

/// 处于冲突状态的文件（绝对路径）。
pub(super) async fn unmerged_files(ctx: &RepoCtx) -> Vec<String> {
    let args = [
        sc::ARG_DIFF,
        sc::ARG_NAME_ONLY,
        sc::ARG_DIFF_FILTER_UNMERGED,
        sc::ARG_NUL,
    ];
    let Ok(out) = ctx
        .run(&args, DEFAULT_TIMEOUT, codes::SYNC_FAILED, sc::ARG_DIFF)
        .await
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(|p| ctx.root.join(p).to_string_lossy().into_owned())
        .collect()
}
