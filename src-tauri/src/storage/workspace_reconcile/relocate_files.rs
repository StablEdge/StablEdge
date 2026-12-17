//! Move 提交后的文件型记录改写（0.4.7 接口-A §5.2）：逐项、幂等，失败只记 warning 不回滚库。
//!
//! 库事务里写下的 `workspace_relocate_pending:<uuid>` 是续做凭据：全部做完、没有 warning 才删；
//! 有 warning 就留着，等启动时（[`resume_pending_relocations`]）或下次 confirm 前重跑。
//! 前缀替换天然幂等：已换过的值落在新根下，不再匹配旧根。

use super::super::db::{open_user_db, runtime_get, threads_in_workspace};
use super::relocate_db::{pending_key, PendingRelocation, PENDING_KEY_PREFIX};
use super::{
    workspace_reconcile_apply_db, ReconcileApplied, ReconcileError, WorkspaceReconcileApplyRequest,
};
use crate::cicd::store::CicdStore;
use std::path::{Path, PathBuf};

/// 一次文件型改写的计数与没改成的条目。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct FilesRewrite {
    pub cicd_bindings: u64,
    pub worktrees: u64,
    pub edit_cache: u64,
    pub warnings: Vec<String>,
}

/// 读出 pending 值和该项目名下的对话 id；没有 pending 返回 `None`。
fn load_pending(
    user_root: &Path,
    uuid: &str,
) -> Result<Option<(PendingRelocation, Vec<String>)>, String> {
    let conn = open_user_db(user_root).map_err(|error| format!("open user.db: {error}"))?;
    let key = pending_key(uuid);
    let Some(raw) =
        runtime_get(&conn, &key).map_err(|error| format!("read pending relocation: {error}"))?
    else {
        return Ok(None);
    };
    let pending: PendingRelocation = match serde_json::from_str(&raw) {
        Ok(pending) => pending,
        Err(error) => {
            // 值坏了没法续做，留着只会每次启动都报错：删掉并报出来。
            let _ = conn.execute("DELETE FROM runtime_state WHERE key=?1", [&key]);
            return Err(format!(
                "pending relocation for {uuid} is unreadable: {error}"
            ));
        }
    };
    let thread_ids = threads_in_workspace(&conn, uuid)
        .map_err(|error| format!("list workspace threads: {error}"))?
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    Ok(Some((pending, thread_ids)))
}

/// 按 pending 键把项目 `uuid` 的文件型记录换到新根；没有 pending 返回 `Ok(None)`。
pub async fn finish_relocation(
    user_root: &Path,
    uuid: &str,
) -> Result<Option<FilesRewrite>, String> {
    let Some((pending, thread_ids)) = load_pending(user_root, uuid)? else {
        return Ok(None);
    };
    let old_root = PathBuf::from(&pending.old_root);
    let new_root = PathBuf::from(&pending.new_root);
    let mut done = FilesRewrite::default();

    match CicdStore::new(user_root).relocate_root(uuid, &old_root, &new_root) {
        Ok(count) => done.cicd_bindings = count,
        Err(error) => done.warnings.push(format!("cicd records: {error}")),
    }

    let worktrees = crate::git_worktree::relocate_records(user_root, &old_root, &new_root);
    done.worktrees = worktrees.rewritten;
    done.warnings.extend(worktrees.warnings);
    for (repo_root, dirs) in &worktrees.repair {
        if let Err(error) = crate::git_worktree::repair_worktrees(repo_root, dirs).await {
            done.warnings.push(format!(
                "git worktree repair {}: {error}",
                repo_root.display()
            ));
        }
    }

    let edits = crate::edit_cache::relocate_threads(user_root, &thread_ids, &old_root, &new_root);
    done.edit_cache = edits.rewritten;
    done.warnings.extend(edits.warnings);

    if done.warnings.is_empty() {
        let conn = open_user_db(user_root).map_err(|error| format!("open user.db: {error}"))?;
        conn.execute(
            "DELETE FROM runtime_state WHERE key=?1",
            [&pending_key(uuid)],
        )
        .map_err(|error| format!("clear pending relocation: {error}"))?;
    }
    Ok(Some(done))
}

/// 列出全部 pending 的项目 uuid（前缀在 Rust 里比，不用 `LIKE`）。
fn pending_uuids(user_root: &Path) -> Result<Vec<String>, String> {
    let conn = open_user_db(user_root).map_err(|error| format!("open user.db: {error}"))?;
    let mut statement = conn
        .prepare("SELECT key FROM runtime_state")
        .map_err(|error| format!("prepare pending relocations: {error}"))?;
    let keys = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| format!("scan pending relocations: {error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("decode pending relocations: {error}"))?;
    Ok(keys
        .into_iter()
        .filter_map(|key| key.strip_prefix(PENDING_KEY_PREFIX).map(str::to_owned))
        .filter(|uuid| !uuid.is_empty())
        .collect())
}

/// 启动 / 切账号后、以及每次 confirm 前：把上次没做完的重定位续做完。失败只记日志。
pub async fn resume_pending_relocations(user_root: &Path) {
    let uuids = match pending_uuids(user_root) {
        Ok(uuids) => uuids,
        Err(error) => {
            tracing::warn!(%error, "scan pending workspace relocations failed");
            return;
        }
    };
    for uuid in uuids {
        match finish_relocation(user_root, &uuid).await {
            Ok(Some(done)) if !done.warnings.is_empty() => tracing::warn!(
                workspace = %uuid,
                warnings = ?done.warnings,
                "workspace relocation still incomplete"
            ),
            Ok(_) => {}
            Err(error) => tracing::warn!(workspace = %uuid, %error, "resume relocation failed"),
        }
    }
}

/// 库内落地 + 提交后的文件型改写，计数和 warnings 并进 `result.relocated`。
pub async fn workspace_reconcile_apply_full(
    user_root: &Path,
    request: WorkspaceReconcileApplyRequest,
) -> Result<ReconcileApplied, ReconcileError> {
    let mut applied = workspace_reconcile_apply_db(user_root, request)?;
    let uuid = applied.result.workspace_uuid.clone();
    if let Some(summary) = applied.result.relocated.as_mut() {
        match finish_relocation(user_root, &uuid).await {
            Ok(Some(done)) => {
                summary.rewritten.cicd_bindings = done.cicd_bindings;
                summary.rewritten.worktrees = done.worktrees;
                summary.rewritten.edit_cache = done.edit_cache;
                summary.warnings.extend(done.warnings);
            }
            Ok(None) => {}
            Err(error) => summary.warnings.push(error),
        }
    }
    Ok(applied)
}
