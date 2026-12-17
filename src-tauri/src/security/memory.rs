//! 长期记忆 DB I/O（专用 Security Gateway 路由，绕过通用 `file_write` 的 product_blocked 限制）。
//!
//! 运行时 source of truth：`<user_root>/user.db` 的 `memory_entry` 表。
//! 旧布局 `<user_root>/memory/user.md` 与 `<user_root>/memory/<workspace_uuid>.md`
//! 仅作为一次性兼容导入来源。

use crate::recall::generated_memory_contract::MEMORY_CATALOG_MAX_TITLES_PER_SCOPE;
use crate::recall::memory_kind::{
    derive_title, short_id, MEMORY_KIND_DEEP, MEMORY_KIND_EXPERIENCE,
};
use crate::state::paths;
use crate::storage::db::constants::{
    TABLE_MEMORY_ENTRY, TABLE_MEMORY_ENTRY_AUDIT, TABLE_MEMORY_ENTRY_FTS,
    TABLE_MEMORY_ENTRY_REVISION, TABLE_MEMORY_IMPORT,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// 个人记忆文件名。
pub const MEMORY_USER_FILE: &str = "user.md";

/// scope 契约值：跨进程与 Python `memory_constants` 一致。
pub const MEMORY_SCOPE_USER: &str = "user";

/// scope 契约值：跨进程与 Python `memory_constants` 一致。
pub const MEMORY_SCOPE_PROJECT: &str = "project";

/// 注入用的深刻记忆：全文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DeepMemory {
    pub id: String,
    pub text: String,
    pub created_at: i64,
}

/// 注入用的经验目录条目：只有短编号与标题。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ExperienceTitle {
    pub short_id: String,
    pub title: String,
    pub updated_at: i64,
}

/// `/secure/memory/read` 的结构化结果；格式化只在 Python 一处做。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct LayeredMemory {
    /// 按创建时间从旧到新。
    pub deep: Vec<DeepMemory>,
    /// 按更新时间从新到旧，最多 [`MEMORY_CATALOG_MAX_TITLES_PER_SCOPE`] 条。
    pub experience_catalog: Vec<ExperienceTitle>,
    pub experience_total: u32,
}

#[cfg(test)]
impl LayeredMemory {
    pub fn is_empty(&self) -> bool {
        self.deep.is_empty() && self.experience_total == 0
    }
}

#[derive(Debug, thiserror::Error)]
pub enum MemoryError {
    #[error("Invalid memory scope: {0}")]
    InvalidScope(String),

    #[error("No active project workspace")]
    NoActiveProject,

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("DB error: {0}")]
    Db(#[from] rusqlite::Error),
}

impl From<MemoryError> for crate::security::error::SecurityError {
    fn from(e: MemoryError) -> Self {
        match e {
            MemoryError::InvalidScope(msg) => {
                crate::security::error::SecurityError::Validation(msg)
            }
            MemoryError::NoActiveProject => crate::security::error::SecurityError::Validation(
                "No active project workspace; use scope 'user' or switch to a project conversation"
                    .into(),
            ),
            MemoryError::Io(err) => crate::security::error::SecurityError::Io(err),
            MemoryError::Db(err) => {
                crate::security::error::SecurityError::Validation(err.to_string())
            }
        }
    }
}

/// 记忆根目录 `<user_root>/memory/`。段名单一来源见 [`crate::state::paths::MEMORY`]。
pub fn memory_dir(user_root: &Path) -> PathBuf {
    user_root.join(paths::MEMORY)
}

/// 个人记忆路径。
pub fn memory_path_user(user_root: &Path) -> PathBuf {
    memory_dir(user_root).join(MEMORY_USER_FILE)
}

/// 按 scope 校验并解析 DB 查询中的 workspace 条件。
pub fn resolve_memory_workspace<'a>(
    scope: &str,
    project_uuid: Option<&'a str>,
) -> Result<Option<&'a str>, MemoryError> {
    match scope {
        MEMORY_SCOPE_USER => Ok(None),
        MEMORY_SCOPE_PROJECT => {
            let uuid = project_uuid.ok_or(MemoryError::NoActiveProject)?;
            Ok(Some(uuid))
        }
        other => Err(MemoryError::InvalidScope(other.to_string())),
    }
}

/// 读取指定 scope 的深刻记忆全文与经验标题目录。
pub fn read_memory(
    conn: &Connection,
    scope: &str,
    project_uuid: Option<&str>,
) -> Result<LayeredMemory, MemoryError> {
    let workspace = resolve_memory_workspace(scope, project_uuid)?;
    let visible = "scope = ?1 AND workspace_uuid IS ?2 AND deleted_at IS NULL AND kind = ";
    let deep = conn
        .prepare(&format!(
            "SELECT id, text, created_at FROM {TABLE_MEMORY_ENTRY} \
             WHERE {visible}'{MEMORY_KIND_DEEP}' ORDER BY created_at ASC, id ASC"
        ))?
        .query_map(params![scope, workspace], |row| {
            Ok(DeepMemory {
                id: row.get(0)?,
                text: row.get(1)?,
                created_at: row.get(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let experience_catalog = conn
        .prepare(&format!(
            "SELECT id, title, updated_at FROM {TABLE_MEMORY_ENTRY} \
             WHERE {visible}'{MEMORY_KIND_EXPERIENCE}' \
             ORDER BY updated_at DESC, id ASC LIMIT ?3"
        ))?
        .query_map(
            params![scope, workspace, MEMORY_CATALOG_MAX_TITLES_PER_SCOPE as i64],
            |row| {
                Ok(ExperienceTitle {
                    short_id: short_id(&row.get::<_, String>(0)?),
                    title: row.get(1)?,
                    updated_at: row.get(2)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let experience_total: u32 = conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM {TABLE_MEMORY_ENTRY} WHERE {visible}'{MEMORY_KIND_EXPERIENCE}'"
        ),
        params![scope, workspace],
        |row| row.get(0),
    )?;
    Ok(LayeredMemory {
        deep,
        experience_catalog,
        experience_total,
    })
}

fn memory_entry_id() -> String {
    format!("mem-{}", uuid::Uuid::new_v4())
}

fn current_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn sha256_hex(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

/// 从旧 Markdown 文件幂等导入到 DB。旧文件不再作为运行时 source of truth。
pub fn import_legacy_markdown(conn: &Connection, user_root: &Path) -> Result<(), MemoryError> {
    crate::storage::legacy_once::run("memory.markdown", user_root, || {
        import_legacy_markdown_files(conn, user_root)
    })
}

fn import_legacy_markdown_files(conn: &Connection, user_root: &Path) -> Result<(), MemoryError> {
    import_legacy_file(conn, &memory_path_user(user_root), MEMORY_SCOPE_USER, None)?;
    let dir = memory_dir(user_root);
    if !dir.exists() {
        return Ok(());
    }
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() || path.file_name().and_then(|n| n.to_str()) == Some(MEMORY_USER_FILE) {
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Some(workspace_uuid) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        import_legacy_file(conn, &path, MEMORY_SCOPE_PROJECT, Some(workspace_uuid))?;
    }
    Ok(())
}

fn import_legacy_file(
    conn: &Connection,
    path: &Path,
    scope: &str,
    project_uuid: Option<&str>,
) -> Result<(), MemoryError> {
    if !path.exists() {
        return Ok(());
    }
    let source_key = legacy_source_key(scope, project_uuid, path);
    let imported: Option<String> = conn
        .query_row(
            &format!("SELECT source_hash FROM {TABLE_MEMORY_IMPORT} WHERE source_key = ?1"),
            params![source_key],
            |row| row.get(0),
        )
        .optional()?;
    if imported.is_some() {
        return Ok(());
    }
    let content = std::fs::read_to_string(path)?;
    let hash = sha256_hex(&content);
    let workspace = resolve_memory_workspace(scope, project_uuid)?;
    let source_key = legacy_source_key(scope, project_uuid, path);
    let now = current_millis();
    atomic_memory_write(conn, |conn| {
        let already_imported: bool = conn.query_row(
            &format!("SELECT COUNT(*) > 0 FROM {TABLE_MEMORY_IMPORT} WHERE source_key=?1"),
            [&source_key],
            |row| row.get(0),
        )?;
        if already_imported {
            return Ok(());
        }
        if !content.trim().is_empty() {
            insert_complete_memory(
                conn,
                &memory_entry_id(),
                scope,
                workspace,
                content.trim(),
                now,
                "import",
            )?;
        }
        conn.execute(
            &format!(
                "INSERT INTO {TABLE_MEMORY_IMPORT} (source_key, source_hash, imported_at) \
                 VALUES (?1, ?2, ?3)"
            ),
            params![source_key, hash, now],
        )?;
        Ok(())
    })
}

fn atomic_memory_write(
    conn: &Connection,
    operation: impl FnOnce(&Connection) -> rusqlite::Result<()>,
) -> Result<(), MemoryError> {
    conn.execute_batch("BEGIN IMMEDIATE")?;
    match operation(conn) {
        Ok(()) => match conn.execute_batch("COMMIT") {
            Ok(()) => Ok(()),
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(MemoryError::Db(error))
            }
        },
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(MemoryError::Db(error))
        }
    }
}

fn insert_complete_memory(
    conn: &Connection,
    id: &str,
    scope: &str,
    workspace: Option<&str>,
    text: &str,
    now: i64,
    action: &str,
) -> rusqlite::Result<()> {
    let title = derive_title(text);
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_MEMORY_ENTRY} \
             (id,scope,workspace_uuid,text,tags_json,source,created_at,updated_at,revision,\
              kind,title) \
             VALUES (?1,?2,?3,?4,'[]','user',?5,?5,1,'{MEMORY_KIND_EXPERIENCE}',?6)"
        ),
        params![id, scope, workspace, text, now, title],
    )?;
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_MEMORY_ENTRY_REVISION} \
             (entry_id,revision,scope,workspace_uuid,text,tags_json,source,source_ref,\
              created_at,updated_at,deleted_at,kind,title) \
             VALUES (?1,1,?2,?3,?4,'[]','user',NULL,?5,?5,NULL,'{MEMORY_KIND_EXPERIENCE}',?6)"
        ),
        params![id, scope, workspace, text, now, title],
    )?;
    conn.execute(
        &format!("INSERT INTO {TABLE_MEMORY_ENTRY_FTS} (id,text,tags,title) VALUES (?1,?2,'',?3)"),
        params![id, text, title],
    )?;
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_MEMORY_ENTRY_AUDIT} \
             (entry_id,revision,action,scope,workspace_uuid,occurred_at) \
             VALUES (?1,1,?2,?3,?4,?5)"
        ),
        params![id, action, scope, workspace, now],
    )?;
    Ok(())
}

fn legacy_source_key(scope: &str, project_uuid: Option<&str>, path: &Path) -> String {
    match (scope, project_uuid) {
        (MEMORY_SCOPE_USER, _) => format!("{MEMORY_SCOPE_USER}:{}", MEMORY_USER_FILE),
        (MEMORY_SCOPE_PROJECT, Some(uuid)) => format!("{MEMORY_SCOPE_PROJECT}:{uuid}.md"),
        _ => path.to_string_lossy().to_string(),
    }
}

#[cfg(test)]
#[path = "memory/tests.rs"]
mod tests;
