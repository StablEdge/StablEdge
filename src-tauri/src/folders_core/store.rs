//! 分组读写的 SQL，全是 `&Connection` 上的同步函数（单测直接用临时库跑）。写操作各自一个
//! IMMEDIATE 短事务，并在事务里顺手清掉残留归属（见 [`prune_orphans`]）。

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction};

use super::constants::MAX_FOLDERS_PER_WORKSPACE;
use super::normalize::{color_or_default, folder_name, icon_or_default, known_color, known_icon};
use super::types::{
    FolderAssignment, FolderCreate, FolderError, FolderPatch, FolderSnapshot, Missing,
    SidebarFolder,
};
use crate::storage::db::busy::immediate_with_retry_as;

/// 重排与移动对话在 `store_move.rs`（拆出守行数），调用方照旧写 `store::reorder` / `store::move_thread`。
pub(super) use super::store_move::{move_thread, reorder};

const FOLDER_SELECT: &str = "SELECT id, workspace_uuid, name, icon, color, pinned, position, \
     created_at, updated_at FROM sidebar_folder";
/// 显示顺序：置顶在前，同一档按 `position`，`position` 相同（旧数据）再按创建时间与 id 稳定排。
const DISPLAY_ORDER: &str = "ORDER BY pinned DESC, position ASC, created_at ASC, id ASC";
const ASSIGNMENTS_SQL: &str = "SELECT tf.thread_id, tf.folder_id FROM thread_folder tf \
     JOIN sidebar_folder f ON f.id = tf.folder_id \
     JOIN thread t ON t.id = tf.thread_id AND COALESCE(t.workspace_uuid, '') = f.workspace_uuid \
     WHERE f.workspace_uuid = ?1 ORDER BY tf.thread_id";
/// 残留归属：对话已不在，或对话与分组已不在同一个项目（对话换了项目、分组被删）。
const PRUNE_ORPHANS_SQL: &str = "DELETE FROM thread_folder WHERE NOT EXISTS (\
     SELECT 1 FROM thread t JOIN sidebar_folder f ON f.id = thread_folder.folder_id \
     WHERE t.id = thread_folder.thread_id AND COALESCE(t.workspace_uuid, '') = f.workspace_uuid)";

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn folder_from_row(row: &Row<'_>) -> rusqlite::Result<SidebarFolder> {
    Ok(SidebarFolder {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        name: row.get(2)?,
        icon: row.get(3)?,
        color: row.get(4)?,
        pinned: row.get::<_, i64>(5)? != 0,
        position: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

pub(super) fn read_folder(conn: &Connection, id: &str) -> rusqlite::Result<Option<SidebarFolder>> {
    let sql = format!("{FOLDER_SELECT} WHERE id = ?1");
    conn.query_row(&sql, [id], folder_from_row).optional()
}

pub(super) fn folders_of(
    conn: &Connection,
    workspace_id: &str,
) -> rusqlite::Result<Vec<SidebarFolder>> {
    let sql = format!("{FOLDER_SELECT} WHERE workspace_uuid = ?1 {DISPLAY_ORDER}");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([workspace_id], folder_from_row)?;
    rows.collect()
}

fn assignments_of(
    conn: &Connection,
    workspace_id: &str,
) -> rusqlite::Result<Vec<FolderAssignment>> {
    let mut stmt = conn.prepare(ASSIGNMENTS_SQL)?;
    let rows = stmt.query_map([workspace_id], |row| {
        Ok(FolderAssignment {
            thread_id: row.get(0)?,
            folder_id: row.get(1)?,
        })
    })?;
    rows.collect()
}

pub(super) fn snapshot(conn: &Connection, workspace_id: &str) -> rusqlite::Result<FolderSnapshot> {
    Ok(FolderSnapshot {
        workspace_id: workspace_id.to_owned(),
        folders: folders_of(conn, workspace_id)?,
        assignments: assignments_of(conn, workspace_id)?,
    })
}

/// 有分组的项目，按 uuid 排（图形版启动时一次拉全）。
pub(super) fn workspaces_with_folders(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT DISTINCT workspace_uuid FROM sidebar_folder ORDER BY workspace_uuid")?;
    let rows = stmt.query_map([], |row| row.get(0))?;
    rows.collect()
}

pub(super) fn workspace_exists(conn: &Connection, workspace_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM workspace WHERE uuid = ?1",
        [workspace_id],
        |row| row.get(0),
    )
}

pub(super) fn folder_count(conn: &Connection, workspace_id: &str) -> rusqlite::Result<usize> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sidebar_folder WHERE workspace_uuid = ?1",
        [workspace_id],
        |row| row.get(0),
    )?;
    Ok(usize::try_from(count).unwrap_or(usize::MAX))
}

pub(super) fn next_position(conn: &Connection, workspace_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE(MAX(position) + 1, 0) FROM sidebar_folder WHERE workspace_uuid = ?1",
        [workspace_id],
        |row| row.get(0),
    )
}

pub(super) fn prune_orphans(conn: &Connection) -> rusqlite::Result<usize> {
    conn.execute(PRUNE_ORPHANS_SQL, [])
}

/// 插入一个分组；同 id 已在时不覆盖，返回 0。
pub(super) fn insert_folder(conn: &Connection, folder: &SidebarFolder) -> rusqlite::Result<usize> {
    conn.execute(
        "INSERT OR IGNORE INTO sidebar_folder \
         (id, workspace_uuid, name, icon, color, pinned, position, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            folder.id,
            folder.workspace_id,
            folder.name,
            folder.icon,
            folder.color,
            i64::from(folder.pinned),
            folder.position,
            folder.created_at,
            folder.updated_at
        ],
    )
}

pub(super) fn in_tx<T>(
    conn: &Connection,
    f: impl FnMut(&Transaction<'_>) -> Result<T, FolderError>,
) -> Result<T, FolderError> {
    immediate_with_retry_as(conn, f, FolderError::from)
}

/// 新建：项目要在、名字非空、没满；排到这个项目的最后。
pub(super) fn create(
    conn: &Connection,
    input: &FolderCreate,
    id: &str,
    now: i64,
) -> Result<SidebarFolder, FolderError> {
    in_tx(conn, |tx| {
        if !workspace_exists(tx, &input.workspace_id)? {
            return Err(FolderError::NotFound(Missing::Workspace));
        }
        let name = folder_name(&input.name)?;
        if folder_count(tx, &input.workspace_id)? >= MAX_FOLDERS_PER_WORKSPACE {
            return Err(FolderError::LimitExceeded);
        }
        let folder = SidebarFolder {
            id: id.to_owned(),
            workspace_id: input.workspace_id.clone(),
            name,
            icon: icon_or_default(input.icon.as_deref()).to_owned(),
            color: color_or_default(input.color.as_deref()).to_owned(),
            pinned: false,
            position: next_position(tx, &input.workspace_id)?,
            created_at: now,
            updated_at: now,
        };
        insert_folder(tx, &folder)?;
        prune_orphans(tx)?;
        Ok(folder)
    })
}

/// 改名、图标、颜色、置顶；返回改后的分组和「有没有实际改动」（没改动不写库）。
pub(super) fn update(
    conn: &Connection,
    folder_id: &str,
    patch: &FolderPatch,
    now: i64,
) -> Result<(SidebarFolder, bool), FolderError> {
    in_tx(conn, |tx| {
        let current = read_folder(tx, folder_id)?.ok_or(FolderError::NotFound(Missing::Folder))?;
        let mut next = current.clone();
        if let Some(raw) = patch.name.as_deref() {
            next.name = folder_name(raw)?;
        }
        if let Some(icon) = patch.icon.as_deref().and_then(known_icon) {
            icon.clone_into(&mut next.icon);
        }
        if let Some(color) = patch.color.as_deref().and_then(known_color) {
            color.clone_into(&mut next.color);
        }
        if let Some(pinned) = patch.pinned {
            next.pinned = pinned;
        }
        if next == current {
            return Ok((current, false));
        }
        next.updated_at = now;
        tx.execute(
            "UPDATE sidebar_folder SET name = ?2, icon = ?3, color = ?4, pinned = ?5, \
             updated_at = ?6 WHERE id = ?1",
            params![
                next.id,
                next.name,
                next.icon,
                next.color,
                i64::from(next.pinned),
                now
            ],
        )?;
        prune_orphans(tx)?;
        Ok((next, true))
    })
}

/// 删分组：组里的对话回到项目根层（删归属，不删对话）。返回分组所在的项目。
pub(super) fn delete(conn: &Connection, folder_id: &str) -> Result<String, FolderError> {
    in_tx(conn, |tx| {
        let folder = read_folder(tx, folder_id)?.ok_or(FolderError::NotFound(Missing::Folder))?;
        tx.execute(
            "DELETE FROM thread_folder WHERE folder_id = ?1",
            [folder_id],
        )?;
        tx.execute("DELETE FROM sidebar_folder WHERE id = ?1", [folder_id])?;
        prune_orphans(tx)?;
        Ok(folder.workspace_id)
    })
}
