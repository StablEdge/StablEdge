//! 应用集成分支前的作用域校验：`subagent_branch.base_root` 记的是派发时项目的绝对路径，
//! 对话开聊后能换项目（办公室对话），只校验仓库会让改动写回旧项目。所以对外的应用入口
//! 都走 [`apply_in_scope`]：要写的目录必须在对话**当前**作用域的本地根下。
//!
//! - 本地项目：等于或位于项目根下；组合项目：在某个本地成员根下；
//! - 全局、未知、SSH：一律拒绝（集成分支只建在本地项目里）；
//! - 对话在会话级工作树里时，工作树里的目录先改写回原项目再判断。

use std::path::Path;

use crate::security::path_norm::norm;
use crate::security::thread_scope::ThreadScope;

use super::super::{rebase_out_of_worktree, session, strip_root, WorktreeError, WorktreeOverlay};
use super::apply::{apply, ApplyOptions, ApplyOutcome};
use super::branches::integration_to_apply;
use super::codes::ERROR_INTEGRATION_OUT_OF_SCOPE;

/// `root` 是否等于或位于对话当前作用域的某个本地根下（按路径组件比，不按字符串前缀）。
pub(super) fn root_in_scope(
    root: &Path,
    scope: &ThreadScope,
    worktree: Option<&WorktreeOverlay>,
) -> bool {
    let roots = match scope {
        ThreadScope::Local { .. } | ThreadScope::Composite { .. } => scope.local_roots(),
        ThreadScope::Global | ThreadScope::Unknown | ThreadScope::Remote { .. } => Vec::new(),
    };
    let rebased = worktree.and_then(|overlay| rebase_out_of_worktree(overlay, root));
    let candidate = norm(rebased.as_deref().unwrap_or(root));
    roots
        .iter()
        .any(|scope_root| strip_root(&candidate, &norm(scope_root)).is_some())
}

fn out_of_scope(base_root: &Path) -> WorktreeError {
    WorktreeError::new(
        ERROR_INTEGRATION_OUT_OF_SCOPE,
        format!(
            "这个集成分支属于原项目（{}），对话已换项目，不能应用到当前项目。\
             需要这些改动时，在当前项目里重新建分支、派子代理后再应用",
            base_root.display()
        ),
    )
}

/// 集成分支能不能写进对话当前作用域：`base_root` 必须在作用域内；卡片上另选了目录
/// （`target_root`）时它也必须在作用域内。只有 `base_root` 已不在磁盘上（项目目录挪走了）
/// 时才只看另选的目录：仓库键另有校验，写入仍落在当前作用域里。
pub(super) fn ensure_in_scope(
    base_root: &Path,
    target_root: Option<&Path>,
    scope: &ThreadScope,
    worktree: Option<&WorktreeOverlay>,
) -> Result<(), WorktreeError> {
    let written = target_root.unwrap_or(base_root);
    let base_checked = target_root.is_none() || base_root.is_dir();
    let base_ok = !base_checked || root_in_scope(base_root, scope, worktree);
    if base_ok && root_in_scope(written, scope, worktree) {
        Ok(())
    } else {
        Err(out_of_scope(base_root))
    }
}

/// 带作用域校验的应用（含 `commit=true`）：Tauri 命令与 `/secure/sandbox/apply` 都走这里。
///
/// 校验通过后按这条集成分支的仓库键应用，校验的与写入的一定是同一条记录。
pub async fn apply_in_scope(
    user_root: &Path,
    thread_id: &str,
    scope: &ThreadScope,
    mut options: ApplyOptions,
) -> Result<ApplyOutcome, WorktreeError> {
    let row = integration_to_apply(
        user_root,
        thread_id,
        options.repo_key.as_deref(),
        options.exec_root.as_deref(),
    )?;
    let worktree = session(thread_id);
    ensure_in_scope(
        Path::new(&row.base_root),
        options.target_root.as_deref(),
        scope,
        worktree.as_deref(),
    )?;
    options.repo_key = Some(row.repo_key);
    apply(user_root, thread_id, options).await
}

#[cfg(test)]
#[path = "apply_scope_tests.rs"]
mod tests;
