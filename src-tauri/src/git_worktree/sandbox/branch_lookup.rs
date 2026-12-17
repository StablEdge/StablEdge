//! 按短名找本对话的分支记录：任务分支名在对话内唯一，集成分支每个仓库一条（v57 起）。

use std::path::{Path, PathBuf};

use crate::storage::db::subagent_branch::{
    self as branches, BranchRow, INTEGRATION_NAME, STATE_APPLIED,
};

use super::super::{WorktreeError, BRANCH_PREFIX};
use super::prepare::{Origin, Target};
use super::{repo_scope, with_db, ERROR_UNKNOWN_BRANCH};

/// 分支记录按对话归属，别的对话的分支在这里一律查不到：提示主 Agent 可以拿旧 ref 当起点另建一条。
pub(super) fn unknown(name: &str) -> WorktreeError {
    WorktreeError::new(
        ERROR_UNKNOWN_BRANCH,
        format!(
            "本对话没有分支 `{name}`：先 branch_create，或用 branch_list 查看。\
             其他对话的分支不能直接用；可以 branch_create(base=\"{BRANCH_PREFIX}<短id>/<名>\") 以它为起点"
        ),
    )
}

/// 本对话的分支记录；没有时返回 `unknown_branch`。`integration` 只有一条时返回它，多条时
/// 返回 `repo_required`（用 [`find_in`] 指定仓库）。
pub(super) fn find(
    user_root: &Path,
    thread_id: &str,
    name: &str,
) -> Result<BranchRow, WorktreeError> {
    find_in(user_root, thread_id, name, None, None)
}

/// 同 [`find`]，集成分支只在 `repo_key` 仓库里找；`exec_root` 用来把候选写成相对路径。
pub(super) fn find_in(
    user_root: &Path,
    thread_id: &str,
    name: &str,
    repo_key: Option<&str>,
    exec_root: Option<&Path>,
) -> Result<BranchRow, WorktreeError> {
    if name != INTEGRATION_NAME {
        return with_db(user_root, |conn| branches::get_task(conn, thread_id, name))?
            .ok_or_else(|| unknown(name));
    }
    let mut rows: Vec<BranchRow> =
        with_db(user_root, |conn| branches::integrations(conn, thread_id))?
            .into_iter()
            .filter(|row| repo_key.is_none() || repo_key == Some(row.repo_key.as_str()))
            .collect();
    match rows.len() {
        0 => Err(unknown(name)),
        1 => Ok(rows.remove(0)),
        _ => {
            let roots: Vec<PathBuf> = rows.iter().map(|r| PathBuf::from(&r.base_root)).collect();
            Err(repo_scope::repo_required("集成分支", &roots, exec_root))
        }
    }
}

/// 取槽时要检出的本对话分支 `name`（`integration` 表示这个仓库的集成分支）；必须与起点目录同一仓库。
pub(super) fn slot_target(
    user_root: &Path,
    thread_id: &str,
    origin: &Origin,
    name: &str,
) -> Result<Target, WorktreeError> {
    let row = find_in(
        user_root,
        thread_id,
        name.trim(),
        Some(&origin.repo_key),
        None,
    )?;
    if row.repo_key != origin.repo_key {
        return Err(WorktreeError::new(
            ERROR_UNKNOWN_BRANCH,
            format!("分支 `{name}` 不属于当前项目的仓库"),
        ));
    }
    Ok(Target::Branch(Box::new(row)))
}

/// `integration_apply` 要应用的集成分支：给了 `repo_key` 就是它；否则只看还没应用的，恰好一条时
/// 用它，多条返回 `repo_required`；都应用过了时退回 [`find_in`] 的口径。
pub(super) fn integration_to_apply(
    user_root: &Path,
    thread_id: &str,
    repo_key: Option<&str>,
    exec_root: Option<&Path>,
) -> Result<BranchRow, WorktreeError> {
    if repo_key.is_some() {
        return find_in(user_root, thread_id, INTEGRATION_NAME, repo_key, exec_root);
    }
    let mut pending: Vec<BranchRow> =
        with_db(user_root, |conn| branches::integrations(conn, thread_id))?
            .into_iter()
            .filter(|row| row.state != STATE_APPLIED)
            .collect();
    match pending.len() {
        0 => find_in(user_root, thread_id, INTEGRATION_NAME, None, exec_root),
        1 => Ok(pending.remove(0)),
        _ => {
            let roots: Vec<PathBuf> = pending
                .iter()
                .map(|r| PathBuf::from(&r.base_root))
                .collect();
            Err(repo_scope::repo_required(
                "待应用的集成分支",
                &roots,
                exec_root,
            ))
        }
    }
}
