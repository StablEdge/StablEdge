//! Move 的库内改写（0.4.7 接口-A §5.1），和 workspace 行的改写在同一个 user.db 事务里，失败整体回滚。
//!
//! 前缀一律在 Rust 里按 `security::path_norm::rebase_under` 比对（分隔符、Windows 大小写、`\\?\`
//! 前缀都归一），只改「以旧根开头」的值，不用 SQL `LIKE`。
//! 事务里同时写 runtime_state 的 `workspace_relocate_pending:<uuid>`，提交后由 `relocate_files`
//! 改文件型记录，全部做完才删。

use super::super::db::constants::WORKSPACE_KIND_COMPOSITE;
use super::super::db::runtime_set;
use super::{WorkspaceRelocateRewritten, WorkspaceRelocateSummary};
use crate::security::path_norm::{external_string, rebase_str, rebase_under};
use rusqlite::{params, Transaction};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// pending 键的前缀；完整键 = 前缀 + 项目 uuid。
pub(super) const PENDING_KEY_PREFIX: &str = "workspace_relocate_pending:";

pub(super) fn pending_key(uuid: &str) -> String {
    format!("{PENDING_KEY_PREFIX}{uuid}")
}

/// pending 键的值：提交后还要把文件型记录从 `old_root` 换到 `new_root`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PendingRelocation {
    pub(super) old_root: String,
    pub(super) new_root: String,
}

/// 选出 `(主键, 路径)`，能换前缀的逐行改写；返回改了几行。
fn rebase_rows(
    tx: &Transaction<'_>,
    select_sql: &str,
    select_param: &str,
    update_sql: &str,
    rebase: impl Fn(&str) -> Option<String>,
) -> Result<u64, String> {
    let rows = {
        let mut statement = tx
            .prepare(select_sql)
            .map_err(|error| format!("prepare relocation scan: {error}"))?;
        let rows = statement
            .query_map([select_param], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| format!("scan relocation rows: {error}"))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("decode relocation rows: {error}"))?;
        rows
    };
    let mut changed = 0u64;
    for (key, value) in rows {
        let Some(next) = rebase(&value) else {
            continue;
        };
        if next == value {
            continue;
        }
        tx.execute(update_sql, params![key, next])
            .map_err(|error| format!("rewrite relocated path: {error}"))?;
        changed += 1;
    }
    Ok(changed)
}

/// 项目 `uuid` 的根从 `old_root` 搬到 `new_root`：改写 §5.1 列出的路径列并写 pending 键。
/// `workspace.path` 本身由调用方（`apply_transaction` 的 upsert）改。
pub(super) fn rewrite_paths(
    tx: &Transaction<'_>,
    uuid: &str,
    old_root: &Path,
    new_root: &Path,
) -> Result<WorkspaceRelocateSummary, String> {
    let new_text = external_string(new_root);
    // 联调组成员快照：成员白名单与 CWD 读的就是它。
    let members = tx
        .execute(
            "UPDATE workspace_member SET member_path=?2 WHERE member_uuid=?1 AND member_path<>?2",
            params![uuid, new_text],
        )
        .map_err(|error| format!("relocate composite members: {error}"))? as u64;
    // 联调组的兼容根（创建时首成员的路径）：只改恰好等于旧根的。
    let composite_roots = rebase_rows(
        tx,
        "SELECT uuid, path FROM workspace WHERE kind=?1",
        WORKSPACE_KIND_COMPOSITE,
        "UPDATE workspace SET path=?2 WHERE uuid=?1",
        |value| {
            let same_root = rebase_under(old_root, Path::new(value), Path::new(value)).is_some();
            rebase_str(value, old_root, new_root).filter(|_| same_root)
        },
    )?;
    let outputs = rebase_rows(
        tx,
        "SELECT id, stored_path FROM output WHERE workspace_uuid=?1",
        uuid,
        "UPDATE output SET stored_path=?2 WHERE id=?1",
        |value| rebase_str(value, old_root, new_root),
    )?;
    let terminal_history = rebase_rows(
        tx,
        "SELECT id, cwd FROM terminal_command_history WHERE workspace_uuid=?1",
        uuid,
        "UPDATE terminal_command_history SET cwd=?2 WHERE id=?1",
        |value| rebase_str(value, old_root, new_root),
    )?;
    let pending = PendingRelocation {
        old_root: external_string(old_root),
        new_root: new_text.clone(),
    };
    let value = serde_json::to_string(&pending).map_err(|error| error.to_string())?;
    runtime_set(tx, &pending_key(uuid), &value)
        .map_err(|error| format!("record pending relocation: {error}"))?;
    Ok(WorkspaceRelocateSummary {
        old_path: pending.old_root,
        new_path: new_text,
        rewritten: WorkspaceRelocateRewritten {
            members,
            composite_roots,
            outputs,
            terminal_history,
            ..Default::default()
        },
        warnings: Vec::new(),
    })
}
