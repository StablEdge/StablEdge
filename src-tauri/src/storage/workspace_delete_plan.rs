//! 删除项目：连带删除哪些会话、怎么删（经 `workspace_ops` 对外导出，命令层调用路径不变）。
//!
//! 连带范围以 `thread.workspace_uuid` 真源为准，不看派生索引 `workspace_thread`：对话开聊后
//! 能换项目，数据找回也可能把旧备份里的「(旧项目, 会话)」行插回来，按索引删会误删已换到
//! 别的项目的会话。规则见 `docs/data-lifecycle.md`「工作区身份与恢复协议」。

use super::db::{open_user_db, workspace_get, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID};
use super::workspace_ops::{delete_ignore_missing_table, is_missing_table_error};
use super::workspace_thread_purge::ThreadPurge;
use rusqlite::params;
use std::path::{Path, PathBuf};

pub struct WorkspaceDeletePlan {
    pub thread_ids: Vec<String>,
    /// 本地工作区的目录（远程为 `None`），用来撤脚本沙箱铺在它上面的持久授权。
    pub local_path: Option<PathBuf>,
}

/// 删这个项目要删的会话：名下普通对话；子代理隐藏线程一条不动（Q-286-6：只有用户删父对话才连带）。
fn doomed_thread_ids(conn: &rusqlite::Connection, uuid: &str) -> Result<Vec<String>, String> {
    let owned = owned_thread_ids(conn, uuid)?;
    super::db::subagent_lineage::without_subagent_threads(conn, &owned)
        .map_err(|e| format!("skip subagent threads: {e}"))
}

/// 列出归属该工作区的会话 id（`thread.workspace_uuid` 指向它）；`thread` 表缺失时视为没有。
/// 被删项目名下的陈旧索引行由 `delete_workspace_records` 整体清掉。
fn owned_thread_ids(conn: &rusqlite::Connection, uuid: &str) -> Result<Vec<String>, String> {
    let mut stmt = match conn.prepare("SELECT id FROM thread WHERE workspace_uuid = ?1 ORDER BY id")
    {
        Ok(stmt) => stmt,
        Err(e) if is_missing_table_error(&e) => return Ok(Vec::new()),
        Err(e) => return Err(format!("prepare thread list: {e}")),
    };
    let ids = stmt
        .query_map(params![uuid], |row| row.get::<_, String>(0))
        .map_err(|e| format!("query thread list: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("collect thread list: {e}"))?;
    Ok(ids)
}

/// 读取待删除工作区名下的会话，供命令层在删记录后清理会话目录；工作区不存在时为 `None`。
pub fn workspace_delete_plan(
    user_root: &Path,
    uuid: &str,
) -> Result<Option<WorkspaceDeletePlan>, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let Some(row) = workspace_get(&conn, uuid).map_err(|e| format!("get: {e}"))? else {
        return Ok(None);
    };
    let thread_ids = doomed_thread_ids(&conn, uuid)?;
    let local_path = (row.kind == super::db::constants::WORKSPACE_KIND_LOCAL).then_some(row.path);
    Ok(Some(WorkspaceDeletePlan {
        thread_ids,
        local_path,
    }))
}

/// 删除工作区 DB 记录及其名下会话（`thread.workspace_uuid` 指向它的会话）；索引里
/// 指向它、但会话已换到别的项目的行只清索引，不删会话。项目目录（本地 / 远端）是用户数据，
/// 任何情况下都不随记录删除；本函数只处理 user.db 真源，避免前端
/// “看起来删了、重启又回来”的假删除。
pub fn delete_workspace_records(user_root: &Path, uuid: &str) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("begin delete tx: {e}"))?;
    let thread_ids = doomed_thread_ids(&tx, uuid)?;
    super::db::subagent_lineage::stamp_instance_parents(&tx, &thread_ids)
        .map_err(|e| format!("stamp subagent parents: {e}"))?;
    let mut purge = ThreadPurge::new();
    for thread_id in &thread_ids {
        purge.purge(&tx, thread_id)?;
    }

    delete_ignore_missing_table(
        &tx,
        "DELETE FROM workspace_thread WHERE workspace_uuid = ?1",
        uuid,
    )?;
    // 联调组成员行：bundled SQLite 编译时默认开启外键（SQLITE_DEFAULT_FOREIGN_KEYS=1），
    // 这里仍显式删除，不依赖连接上的 PRAGMA。删组不删成员项目本体（草案 4.4）。
    delete_ignore_missing_table(
        &tx,
        "DELETE FROM workspace_member WHERE composite_uuid = ?1",
        uuid,
    )?;
    // 侧栏分组与归组：同一事务里清，表不存在时跳过；提交后再广播。
    let folders_purged = crate::folders_core::purge_workspace(&tx, uuid)
        .map_err(|e| format!("purge sidebar folders: {e}"))?;
    tx.execute("DELETE FROM workspace WHERE uuid = ?1", params![uuid])
        .map_err(|e| format!("delete workspace: {e}"))?;
    tx.execute(
        "DELETE FROM runtime_state WHERE key = ?1 AND value = ?2",
        params![RUNTIME_KEY_ACTIVE_WORKSPACE_UUID, uuid],
    )
    .map_err(|e| format!("clear active workspace: {e}"))?;
    tx.commit().map_err(|e| format!("commit delete tx: {e}"))?;
    purge.notify();
    if folders_purged {
        if let Ok(ctx) = crate::host::context() {
            crate::folders_core::notify_changed(ctx, uuid);
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "workspace_delete_plan_tests.rs"]
mod tests;
