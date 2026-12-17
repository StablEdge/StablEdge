//! 读侧与启用版本管理：状态、基线、`ensure_repo`、分支列表、身份读取。

use std::path::PathBuf;

use crate::commands::error::CommandResult;
use crate::commands::git::to_serializable;
use crate::git_ops::branch::GitBranchesResponse;
use crate::git_ops::identity::GitIdentityResponse;
use crate::git_ops::{actions, workflow, EnsureRepoResponse, GitIdentityInput, REASON_INIT};
use crate::git_status::discover::nested_repo_roots;
use crate::git_status::member_scope::same_canonical_dir;
use crate::git_status::{
    load_git_baseline, load_git_status_cached, GitBaselineResponse, GitStatusResponse,
};
use crate::state::AppState;

use super::emit_repo_changed;

/// 路径落在激活的 SSH 远程工作区里：本机没有它的 git 仓库。
async fn remote_git_path(state: &AppState, path: &str) -> bool {
    crate::commands::file_manager::fs_dispatch::remote_profile_for(state, path)
        .await
        .is_some()
}

/// 指定工作区根的 git 改动状态（文件树 diff 徽标、状态栏）。没有根边界时返回非仓库正常态。
///
/// `workspace_roots` 算工作区根（不含子仓库，见 [`crate::commands::git::workspace_roots`]），
/// 在阻塞线程池里跑；这里只补上 `root` 自己下面的子仓库。
pub async fn status<F>(
    state: &AppState,
    workspace_roots: F,
    root: String,
) -> CommandResult<GitStatusResponse>
where
    F: FnOnce() -> Vec<PathBuf> + Send + 'static,
{
    if remote_git_path(state, &root).await {
        return Ok(GitStatusResponse::not_a_repo());
    }
    let requested = PathBuf::from(root);
    // 读工作区运行时要走 sqlite，扫子仓库要遍历目录：都是阻塞 IO，放进阻塞线程池。
    let (workspace_roots, nested) = crate::runtime::spawn_blocking({
        let requested = requested.clone();
        move || {
            let workspace_roots = workspace_roots();
            let nested = workspace_roots
                .iter()
                .find(|root| same_canonical_dir(root, &requested))
                .map(|root| nested_repo_roots(root))
                .unwrap_or_default();
            (workspace_roots, nested)
        }
    })
    .await
    .unwrap_or_default();
    if workspace_roots.is_empty() {
        return Ok(GitStatusResponse::not_a_repo());
    }
    let roots: Vec<PathBuf> = workspace_roots.into_iter().chain(nested.clone()).collect();
    let mut response = load_git_status_cached(&requested, &roots)
        .await
        .map_err(to_serializable)?;
    response.nested_repo_roots = nested
        .iter()
        .map(|root| root.to_string_lossy().into_owned())
        .collect();
    Ok(response)
}

/// 指定文件在 HEAD 的基线内容（编辑器行号槽 diff 对照）。
pub async fn file_baseline(
    state: &AppState,
    roots: &[PathBuf],
    path: String,
) -> CommandResult<GitBaselineResponse> {
    if remote_git_path(state, &path).await || roots.is_empty() {
        return Ok(GitBaselineResponse::absent());
    }
    load_git_baseline(&PathBuf::from(path), roots)
        .await
        .map_err(to_serializable)
}

/// 把 `root` 初始化为 git 仓库（init + 首提建立 HEAD），已是仓库则幂等。真的初始化了才广播。
pub async fn ensure_repo(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    identity: Option<GitIdentityInput>,
) -> CommandResult<EnsureRepoResponse> {
    if remote_git_path(state, &root).await {
        return Ok(EnsureRepoResponse {
            initialized: false,
            repo_root: root,
        });
    }
    let result = crate::git_ops::ensure_repo(&PathBuf::from(&root), roots, identity.as_ref()).await;
    if matches!(&result, Ok(response) if response.initialized) {
        emit_repo_changed(&root, REASON_INIT);
    }
    result.map_err(to_serializable)
}

/// 仓库的本地 / 远程分支（只读本地 refs）。
pub async fn branches(roots: &[PathBuf], root: String) -> CommandResult<GitBranchesResponse> {
    workflow::list_branches(&PathBuf::from(root), roots)
        .await
        .map_err(to_serializable)
}

/// 当前仓库生效的提交身份与来源。
pub async fn identity_get(roots: &[PathBuf], root: String) -> CommandResult<GitIdentityResponse> {
    actions::identity_get(&PathBuf::from(root), roots)
        .await
        .map_err(to_serializable)
}
