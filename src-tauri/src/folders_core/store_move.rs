//! 分组的重排与对话移入移出（从 `store.rs` 拆出守行数）；同样是 `&Connection` 上的同步函数，
//! 各自一个 IMMEDIATE 短事务，并在事务里顺手清掉残留归属。调用方照旧经 `store::` 访问。

use rusqlite::{params, Connection, OptionalExtension};

use super::constants::GLOBAL_WORKSPACE;
use super::normalize::reorder_ids;
use super::store::{in_tx, prune_orphans, read_folder};
use super::types::{FolderError, Missing};
use crate::storage::db::{thread_workspace_binding, ThreadBinding};

/// 存储顺序（不分置顶），reorder 按它补齐没列出的分组。
const POSITION_ORDER: &str = "ORDER BY position ASC, created_at ASC, id ASC";

/// 按给定顺序重排（规则见 [`reorder_ids`]）。返回有没有实际改动。
pub(super) fn reorder(
    conn: &Connection,
    workspace_id: &str,
    ordered_ids: &[String],
    now: i64,
) -> Result<bool, FolderError> {
    in_tx(conn, |tx| {
        let sql = format!(
            "SELECT id, position FROM sidebar_folder WHERE workspace_uuid = ?1 {POSITION_ORDER}"
        );
        let mut stmt = tx.prepare(&sql)?;
        let current: Vec<(String, i64)> = stmt
            .query_map([workspace_id], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        drop(stmt);
        let mut changed = false;
        for (index, id) in reorder_ids(&current, ordered_ids)?.iter().enumerate() {
            let position = i64::try_from(index).unwrap_or(i64::MAX);
            let before = current.iter().find(|(cid, _)| cid == id).map(|(_, p)| *p);
            if before != Some(position) {
                tx.execute(
                    "UPDATE sidebar_folder SET position = ?2, updated_at = ?3 WHERE id = ?1",
                    params![id, position, now],
                )?;
                changed = true;
            }
        }
        prune_orphans(tx)?;
        Ok(changed)
    })
}

/// 移动对话：`folder_id` 为 `None` 是移出分组。返回对话所在项目（全局对话为空串）和有没有实际改动。
pub(super) fn move_thread(
    conn: &Connection,
    thread_id: &str,
    folder_id: Option<&str>,
    now: i64,
) -> Result<(String, bool), FolderError> {
    in_tx(conn, |tx| {
        let workspace = match thread_workspace_binding(tx, thread_id)? {
            ThreadBinding::Missing => return Err(FolderError::NotFound(Missing::Thread)),
            ThreadBinding::Global => None,
            ThreadBinding::Workspace(uuid) => Some(uuid),
        };
        let Some(folder_id) = folder_id else {
            let removed = tx.execute(
                "DELETE FROM thread_folder WHERE thread_id = ?1",
                [thread_id],
            )?;
            prune_orphans(tx)?;
            let workspace = workspace.unwrap_or_else(|| GLOBAL_WORKSPACE.to_owned());
            return Ok((workspace, removed > 0));
        };
        let Some(workspace) = workspace else {
            return Err(FolderError::ThreadNotInProject);
        };
        let folder = read_folder(tx, folder_id)?
            .filter(|folder| folder.workspace_id == workspace)
            .ok_or(FolderError::NotFound(Missing::Folder))?;
        let current: Option<String> = tx
            .query_row(
                "SELECT folder_id FROM thread_folder WHERE thread_id = ?1",
                [thread_id],
                |row| row.get(0),
            )
            .optional()?;
        if current.as_deref() == Some(folder.id.as_str()) {
            return Ok((workspace, false));
        }
        tx.execute(
            "INSERT OR REPLACE INTO thread_folder (thread_id, folder_id, updated_at) \
             VALUES (?1, ?2, ?3)",
            params![thread_id, folder.id, now],
        )?;
        prune_orphans(tx)?;
        Ok((workspace, true))
    })
}
