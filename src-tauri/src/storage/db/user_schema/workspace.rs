//! `workspace` 表访问与 thread → workspace 绑定查询。

use super::*;
use crate::storage::db::workspace_order::WORKSPACE_LIST_ORDER_BY;

pub(super) fn row_to_workspace(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkspaceRow> {
    Ok(WorkspaceRow {
        uuid: row.get(0)?,
        // 早期对账把 canonicalize 的 `\\?\` 前缀原样落了库；前端与 git 按字符串比路径，
        // 带前缀的那一份会和文件树、编辑器标签全部失配。
        path: PathBuf::from(crate::security::path_norm::external_string(Path::new(
            &row.get::<_, String>(1)?,
        ))),
        name: row.get(2)?,
        created_at: row.get(3)?,
        last_opened_at: row.get(4)?,
        is_pinned: row.get::<_, i64>(5)? != 0,
        kind: row.get(6)?,
        ssh_profile_id: row.get(7)?,
        sort_order: row.get(8)?,
        archived_at: row.get(9)?,
    })
}

pub(super) const WORKSPACE_SELECT_COLUMNS: &str = "uuid, path, name, created_at, last_opened_at, \
     is_pinned, kind, ssh_profile_id, sort_order, archived_at";

/// 列出全部工作区：置顶段在前，段内按手动顺序（规则见 `workspace_order`）。
pub fn workspace_list(conn: &Connection) -> rusqlite::Result<Vec<WorkspaceRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {WORKSPACE_SELECT_COLUMNS} FROM workspace {WORKSPACE_LIST_ORDER_BY}",
    ))?;
    let rows = stmt.query_map([], row_to_workspace)?;
    rows.collect()
}

/// 按 uuid 查询工作区。
pub fn workspace_get(conn: &Connection, uuid: &str) -> rusqlite::Result<Option<WorkspaceRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {WORKSPACE_SELECT_COLUMNS} FROM workspace WHERE uuid = ?1",
    ))?;
    Ok(stmt.query_row(params![uuid], row_to_workspace).ok())
}

/// 插入或更新工作区记录。
///
/// `INSERT OR REPLACE` 会整行重写，`archived_at` 必须随行写回，否则打开项目、刷新
/// `last_opened_at` 会把归档状态清掉（调用方从已有行构造时保留原值）。
pub fn workspace_upsert(conn: &Connection, row: &WorkspaceRow) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO workspace (uuid, path, name, created_at, last_opened_at, is_pinned, kind, ssh_profile_id, sort_order, archived_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            row.uuid,
            row.path.to_string_lossy().to_string(),
            row.name,
            row.created_at,
            row.last_opened_at,
            row.is_pinned as i64,
            row.kind,
            row.ssh_profile_id,
            row.sort_order,
            row.archived_at,
        ],
    )?;
    Ok(())
}

/// 改工作区路径（仅改 `path`，保留其他字段）。
///
/// 联调组换了排序第一项时用它，而不是走 `workspace_upsert`：那条是 `INSERT OR REPLACE`，
/// 会先删掉旧行，`workspace_member` 的 `ON DELETE CASCADE` 随之把成员整片带走。
pub fn workspace_set_path(conn: &Connection, uuid: &str, path: &Path) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE workspace SET path = ?2 WHERE uuid = ?1",
        params![uuid, path.to_string_lossy().to_string()],
    )?;
    Ok(())
}

/// 把已有 local 工作区原地升级为联调组：改 `kind` + `path`，不删除行，以保留 uuid 与对话绑定。
pub fn workspace_set_kind_and_path(
    conn: &Connection,
    uuid: &str,
    kind: &str,
    path: &Path,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE workspace SET kind = ?2, path = ?3, ssh_profile_id = NULL WHERE uuid = ?1",
        params![uuid, kind, path.to_string_lossy().to_string()],
    )?;
    Ok(())
}

/// 重命名工作区（仅改 `name`，保留其他字段）。
pub fn workspace_rename(conn: &Connection, uuid: &str, name: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE workspace SET name = ?2 WHERE uuid = ?1",
        params![uuid, name],
    )?;
    Ok(())
}

/// 置顶 / 取消置顶工作区。
pub fn workspace_set_pinned(conn: &Connection, uuid: &str, pinned: bool) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE workspace SET is_pinned = ?2 WHERE uuid = ?1",
        params![uuid, pinned as i64],
    )?;
    Ok(())
}

/// 写工作区归档时间（`None` = 恢复）。只在归档状态真的变化时写：已归档再归档不改时间、未归档再
/// 恢复不动库。返回是否改了；uuid 不存在时返回 `false`，存在性由调用方先用 [`workspace_get`] 判断。
pub fn workspace_set_archived_at(
    conn: &Connection,
    uuid: &str,
    archived_at: Option<&str>,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE workspace SET archived_at = ?2 \
         WHERE uuid = ?1 AND (archived_at IS NULL) <> (?2 IS NULL)",
        params![uuid, archived_at],
    )?;
    Ok(changed > 0)
}

/// thread → workspace 绑定查询结果。
///
/// 三态语义（per-thread scope 解析的输入，见 `security::thread_scope`）：
/// - `Missing`：thread 行不存在（新对话尚未落库）→ 解析层回落全局现状；
/// - `Global`：行存在但未绑工作区（全局对话）；
/// - `Workspace(uuid)`：绑定到指定工作区（创建后不可改绑，可安全缓存）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ThreadBinding {
    Missing,
    Global,
    Workspace(String),
}

/// 查询 thread 的工作区绑定（真源：`thread.workspace_uuid` 列）。
pub fn thread_workspace_binding(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<ThreadBinding> {
    let mut stmt = conn.prepare("SELECT workspace_uuid FROM thread WHERE id = ?1")?;
    match stmt.query_row(params![thread_id], |row| row.get::<_, Option<String>>(0)) {
        Ok(Some(uuid)) if !uuid.is_empty() => Ok(ThreadBinding::Workspace(uuid)),
        Ok(_) => Ok(ThreadBinding::Global),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(ThreadBinding::Missing),
        Err(e) => Err(e),
    }
}

/// 绑定到某个工作区的对话 `(id, title)`；`workspace_uuid` 为空串表示全局对话。
pub fn threads_in_workspace(
    conn: &Connection,
    workspace_uuid: &str,
) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt =
        conn.prepare("SELECT id, title FROM thread WHERE COALESCE(workspace_uuid, '') = ?1")?;
    let rows = stmt.query_map(params![workspace_uuid], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    rows.collect()
}

#[derive(Debug, Clone)]
pub struct WorkspaceRow {
    pub uuid: String,
    pub path: PathBuf,
    pub name: String,
    pub created_at: String,
    pub last_opened_at: String,
    pub is_pinned: bool,
    /// 工作区类别：见 `constants::WORKSPACE_KIND_LOCAL` / `WORKSPACE_KIND_SSH`。
    pub kind: String,
    /// `kind == ssh` 时关联的 `ssh_profile.id`。
    pub ssh_profile_id: Option<String>,
    /// 侧栏手动顺序；`None` = 没拖过，随最近打开排序（见 `workspace_order`）。
    pub sort_order: Option<i64>,
    /// 归档时间（RFC3339）；`None` = 没归档。0.4.7 开库补列，见 `archive_columns`。
    pub archived_at: Option<String>,
}
