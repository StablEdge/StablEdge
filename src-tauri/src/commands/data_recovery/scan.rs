//! 候选目录枚举与只读统计。
//!
//! 只读：对源 `user.db` 用 `SQLITE_OPEN_READ_ONLY` 打开，查询按列是否存在做降级
//! （旧 schema 可能没有 `is_hidden` / `updated_at` 是 TEXT），不跑迁移、不写任何文件。
//!
//! 0.4.5 P0 起扫描只返回本人目录（判定见 `ownership`）：他人目录不统计、不打开其
//! `user.db`，也不把登录名 / 后端账号 ID 带出宿主。

use super::ownership::{is_current_account_source, CurrentAccount, OwnerLabels};
use super::RecoverySource;
use crate::state::paths::{SKILLS, TASKS, TENANTS, USERS};
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use crate::storage::db::USER_DB_FILE;
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};

/// Skill 用户目录段（与 `python/app/skills/loader.py` 的 `user/` 一致）。
pub(super) const SKILLS_USER_DIR: &str = "user";
/// Skill 目录的元数据文件名。
pub(super) const SKILL_MANIFEST: &str = "SKILL.md";
/// 任务索引文件名（与 `task_storage::layout::fs_layout::TASK_INDEX` 同值；task 域布局
/// 常量是 `pub(crate) mod` 内的 `pub const`，这里直接复用）。
pub(super) use crate::commands::task_storage::layout::fs_layout::{TASK_DEFINITION, TASK_INDEX};

#[derive(Debug, Clone)]
pub(super) struct CandidateRoot {
    pub root: PathBuf,
    pub tenant_id: String,
    pub user_hash: String,
    pub legacy_flat: bool,
}

/// 枚举 `tenants/*/users/*/` 与 v0 扁平 `<config_dir>/<hash>/`，排除当前 `user_root`。
///
/// 只收"看起来像用户容器"的目录：有 `user.db`、或有 `conversations/` / `skills/` / `tasks/`
/// 任一子目录。空目录、暂存目录一律不算。
pub(super) fn candidate_roots(config_dir: &Path, current_root: &Path) -> Vec<CandidateRoot> {
    let mut out = Vec::new();
    let current = canonical_or_self(current_root);

    if let Ok(tenants) = std::fs::read_dir(config_dir.join(TENANTS)) {
        for tenant in tenants.filter_map(Result::ok) {
            if !tenant.path().is_dir() {
                continue;
            }
            let tenant_id = tenant.file_name().to_string_lossy().into_owned();
            let Ok(users) = std::fs::read_dir(tenant.path().join(USERS)) else {
                continue;
            };
            for user in users.filter_map(Result::ok) {
                let root = user.path();
                if !root.is_dir() || canonical_or_self(&root) == current {
                    continue;
                }
                if !looks_like_user_root(&root) {
                    continue;
                }
                out.push(CandidateRoot {
                    user_hash: user.file_name().to_string_lossy().into_owned(),
                    tenant_id: tenant_id.clone(),
                    root,
                    legacy_flat: false,
                });
            }
        }
    }

    // v0 扁平布局：`<config_dir>/<16 位 hex>/`。正常情况下 `migrate_v0_flat_user_root`
    // 已经把它搬走；残留说明当时 rename 失败或两边都有内容被拒绝合并——正是本功能要救的。
    if let Ok(entries) = std::fs::read_dir(config_dir) {
        for entry in entries.filter_map(Result::ok) {
            let root = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if !root.is_dir() || !is_hash_like(&name) || canonical_or_self(&root) == current {
                continue;
            }
            if !looks_like_user_root(&root) {
                continue;
            }
            out.push(CandidateRoot {
                root,
                tenant_id: crate::state::paths::DEFAULT_TENANT_ID.to_owned(),
                user_hash: name,
                legacy_flat: true,
            });
        }
    }

    out.sort_by(|a, b| a.root.cmp(&b.root));
    out
}

/// 只返回本人的候选目录（fail-closed），按最近活动倒序。
pub(super) fn scan_sources(
    config_dir: &Path,
    current_root: &Path,
    current: &CurrentAccount,
) -> Result<Vec<RecoverySource>, String> {
    let labels = OwnerLabels::load(config_dir);
    let mut sources: Vec<RecoverySource> = candidate_roots(config_dir, current_root)
        .into_iter()
        .filter_map(|candidate| {
            let backend_user_id = labels.backend_user_id(&candidate);
            is_current_account_source(current, &candidate, backend_user_id.as_deref())
                .then(|| describe(candidate, &labels, backend_user_id))
        })
        .collect();
    sources.sort_by(|a, b| b.last_activity_at.cmp(&a.last_activity_at));
    Ok(sources)
}

/// 只对已判定为本人的目录调用。
fn describe(
    candidate: CandidateRoot,
    labels: &OwnerLabels,
    backend_user_id: Option<String>,
) -> RecoverySource {
    let db_path = candidate.root.join(USER_DB_FILE);
    let (conversation_count, last_activity_at, schema_version) = match open_read_only(&db_path) {
        Some(conn) => (
            count_visible_threads(&conn),
            latest_thread_activity(&conn),
            read_schema_version(&conn).unwrap_or(0),
        ),
        None => (0, None, 0),
    };
    RecoverySource {
        root: candidate.root.to_string_lossy().into_owned(),
        owner_username: labels.latest_username(&candidate),
        backend_user_id,
        matches_current_account: true,
        skill_count: count_user_skills(&candidate.root),
        task_count: count_tasks(&candidate.root),
        conversation_count,
        last_activity_at,
        schema_version,
        schema_too_new: schema_version > USER_SCHEMA_VERSION,
        tenant_id: candidate.tenant_id,
        user_hash: candidate.user_hash,
        legacy_flat: candidate.legacy_flat,
    }
}

pub(super) fn open_read_only(db_path: &Path) -> Option<Connection> {
    if !db_path.is_file() {
        return None;
    }
    Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_URI,
    )
    .ok()
}

fn table_has_column(conn: &Connection, table: &str, column: &str) -> bool {
    let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info({table})")) else {
        return false;
    };
    let found = match stmt.query_map([], |row| row.get::<_, String>(1)) {
        Ok(rows) => rows.flatten().any(|name| name == column),
        Err(_) => false,
    };
    drop(stmt);
    found
}

fn count_visible_threads(conn: &Connection) -> u32 {
    let sql = if table_has_column(conn, "thread", "is_hidden") {
        "SELECT COUNT(*) FROM thread WHERE is_hidden = 0"
    } else {
        "SELECT COUNT(*) FROM thread"
    };
    conn.query_row(sql, [], |row| row.get::<_, i64>(0))
        .map(|n| n.max(0) as u32)
        .unwrap_or(0)
}

fn latest_thread_activity(conn: &Connection) -> Option<i64> {
    conn.query_row(
        "SELECT MAX(CAST(updated_at AS INTEGER)) FROM thread",
        [],
        |row| row.get::<_, Option<i64>>(0),
    )
    .ok()
    .flatten()
    .filter(|v| *v > 0)
}

pub(super) fn user_skill_dirs(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root.join(SKILLS).join(SKILLS_USER_DIR)) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_dir() && path.join(SKILL_MANIFEST).is_file())
        .collect();
    dirs.sort();
    dirs
}

fn count_user_skills(root: &Path) -> u32 {
    user_skill_dirs(root).len() as u32
}

pub(super) fn task_dirs(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root.join(TASKS)) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_dir() && path.join(TASK_DEFINITION).is_file())
        .collect();
    dirs.sort();
    dirs
}

fn count_tasks(root: &Path) -> u32 {
    let index_path = root.join(TASKS).join(TASK_INDEX);
    if let Ok(text) = std::fs::read_to_string(&index_path) {
        if let Ok(serde_json::Value::Array(items)) =
            serde_json::from_str::<serde_json::Value>(&text)
        {
            return items.len() as u32;
        }
    }
    task_dirs(root).len() as u32
}

fn looks_like_user_root(root: &Path) -> bool {
    root.join(USER_DB_FILE).is_file()
        || root.join(crate::state::paths::CONVERSATIONS).is_dir()
        || root.join(SKILLS).is_dir()
        || root.join(TASKS).is_dir()
}

/// `user_id_to_hash` 的产物：16 位小写 hex。
fn is_hash_like(name: &str) -> bool {
    name.len() == 16 && name.chars().all(|c| c.is_ascii_hexdigit())
}

fn canonical_or_self(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}
