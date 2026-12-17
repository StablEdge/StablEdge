//! 提交、推送、合并、远端配置的域入口（状态栏 P2 / P3），模式同 [`super::workflow`]：
//! 「边界校验 →（运行占用确认）→ 绑定成员仓库 → 同仓库互斥 → 委托子模块」。
//!
//! - 网络操作与提交 / 合并挂取消信号（`git_cancel`）；提交 / 合并注入钩子 PATH；
//! - 合并与中止合并会改动目录文件，过运行占用确认；提交、推送不改工作区文件，不拦。

use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use crate::git_status::error::GitStatusError;

use super::activity::{ensure_confirmed, Gate};
use super::assist::{self, GitAssistContext, GitAssistRequest};
use super::auth_env::RepoCtx;
use super::commit::{self, GitCommitRequest, GitCommitResponse};
use super::commit_constants as cc;
use super::identity::{self, GitIdentityResponse};
use super::merge::{
    self, GitMarkResolvedResponse, GitMergeAbortResponse, GitMergeRequest, GitMergeResponse,
};
use super::push::{self, GitPushAllResponse, GitPushRequest, GitPushResponse};
use super::push_urls::{self, GitPushUrlsResponse};
use super::stash::{self, StashDropResponse};
use super::suggest::{self, GitSuggestRequest, GitSuggestResponse};
use super::{hook_env, repo_lock, resolve_git_root, GitIdentityInput};

/// `git_cancel` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCancelResponse {
    /// 是否有正在执行的操作收到了取消请求。
    pub cancelled: bool,
}

fn open(requested_root: &Path, allowed_roots: &[PathBuf]) -> Result<RepoCtx, GitStatusError> {
    RepoCtx::open(&resolve_git_root(requested_root, allowed_roots)?)
}

async fn with_hook_path(ctx: &mut RepoCtx, resource_dir: Option<&Path>) {
    if let Some(path) = hook_env::hook_path(resource_dir).await {
        ctx.set_env(cc::ENV_PATH, path);
    }
}

/// 取消该仓库正在执行的可取消操作（提交钩子、fetch / pull / push）。
pub fn cancel(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
) -> Result<GitCancelResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    Ok(GitCancelResponse {
        cancelled: repo_lock::cancel(&root),
    })
}

pub async fn identity_get(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
) -> Result<GitIdentityResponse, GitStatusError> {
    let ctx = open(requested_root, allowed_roots)?;
    Ok(identity::get_identity(&ctx).await)
}

pub async fn identity_set(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    input: &GitIdentityInput,
) -> Result<GitIdentityResponse, GitStatusError> {
    let ctx = open(requested_root, allowed_roots)?;
    let _guard = repo_lock::acquire(&ctx.root, "配置提交身份")?;
    identity::set_identity(&ctx, input).await
}

pub async fn commit(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    request: &GitCommitRequest,
    resource_dir: Option<&Path>,
) -> Result<GitCommitResponse, GitStatusError> {
    let mut ctx = open(requested_root, allowed_roots)?;
    let guard = repo_lock::acquire(&ctx.root, "提交")?;
    ctx.attach_cancel(&guard);
    ctx.set_env(
        cc::ENV_LITERAL_PATHSPECS.0,
        cc::ENV_LITERAL_PATHSPECS.1.to_string(),
    );
    with_hook_path(&mut ctx, resource_dir).await;
    commit::commit(&ctx, request).await
}

pub async fn push(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    request: &GitPushRequest,
) -> Result<GitPushResponse, GitStatusError> {
    let mut ctx = open(requested_root, allowed_roots)?;
    let guard = repo_lock::acquire(&ctx.root, "推送")?;
    ctx.attach_cancel(&guard);
    push::push(&mut ctx, request).await
}

pub async fn push_all(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
) -> Result<GitPushAllResponse, GitStatusError> {
    let mut ctx = open(requested_root, allowed_roots)?;
    let guard = repo_lock::acquire(&ctx.root, "推送到所有远端")?;
    ctx.attach_cancel(&guard);
    push::push_all(&mut ctx).await
}

pub async fn merge(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    request: &GitMergeRequest,
    gate: Gate<'_>,
    resource_dir: Option<&Path>,
) -> Result<GitMergeResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    ensure_confirmed(gate, &root, "合并")?;
    let mut ctx = RepoCtx::open(&root)?;
    let _guard = repo_lock::acquire(&root, "合并")?;
    with_hook_path(&mut ctx, resource_dir).await;
    merge::merge(&ctx, request).await
}

pub async fn merge_abort(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    gate: Gate<'_>,
) -> Result<GitMergeAbortResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    ensure_confirmed(gate, &root, "中止合并")?;
    let ctx = RepoCtx::open(&root)?;
    let _guard = repo_lock::acquire(&root, "中止合并")?;
    merge::abort(&ctx).await
}

pub async fn mark_resolved(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    paths: &[String],
    force: bool,
) -> Result<GitMarkResolvedResponse, GitStatusError> {
    let mut ctx = open(requested_root, allowed_roots)?;
    let _guard = repo_lock::acquire(&ctx.root, "标记已解决")?;
    ctx.set_env(
        cc::ENV_LITERAL_PATHSPECS.0,
        cc::ENV_LITERAL_PATHSPECS.1.to_string(),
    );
    merge::mark_resolved(&ctx, paths, force).await
}

pub async fn stash_drop(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    commit: &str,
) -> Result<StashDropResponse, GitStatusError> {
    let ctx = open(requested_root, allowed_roots)?;
    let _guard = repo_lock::acquire(&ctx.root, "删除暂存")?;
    stash::drop_stash(&ctx, commit).await
}

/// 「让 Agent 处理」的背景（只读，不加锁）。
pub async fn assist_context(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    request: &GitAssistRequest,
) -> Result<GitAssistContext, GitStatusError> {
    let ctx = open(requested_root, allowed_roots)?;
    Ok(assist::context(&ctx, request).await)
}

/// AI 起草提交信息 / 合并请求描述（只读，不加锁）；`sidecar_generation` 为空时 sidecar 未就绪。
pub async fn suggest(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    request: &GitSuggestRequest,
    sidecar_generation: Option<u64>,
) -> Result<GitSuggestResponse, GitStatusError> {
    let ctx = open(requested_root, allowed_roots)?;
    let material = suggest::collect(&ctx, request).await?;
    let generation = sidecar_generation.ok_or_else(|| {
        GitStatusError::new(super::codes::SUGGEST_FAILED, "Sidecar 尚未就绪".to_string())
    })?;
    suggest::request_suggestion(generation, material).await
}

pub async fn push_url_add(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    remote: &str,
    url: &str,
) -> Result<GitPushUrlsResponse, GitStatusError> {
    let ctx = open(requested_root, allowed_roots)?;
    let _guard = repo_lock::acquire(&ctx.root, "添加推送地址")?;
    push_urls::add_push_url(&ctx, remote, url).await
}

pub async fn push_url_remove(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    remote: &str,
    url: &str,
) -> Result<GitPushUrlsResponse, GitStatusError> {
    let ctx = open(requested_root, allowed_roots)?;
    let _guard = repo_lock::acquire(&ctx.root, "移除推送地址")?;
    push_urls::remove_push_url(&ctx, remote, url).await
}

pub async fn remote_add(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    name: &str,
    url: &str,
) -> Result<GitPushUrlsResponse, GitStatusError> {
    let ctx = open(requested_root, allowed_roots)?;
    let _guard = repo_lock::acquire(&ctx.root, "添加远端")?;
    push_urls::add_remote(&ctx, name, url).await
}

#[cfg(test)]
#[path = "actions_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "actions_merge_tests.rs"]
mod merge_tests;
