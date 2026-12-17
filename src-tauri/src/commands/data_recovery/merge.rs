//! 合并执行器：源目录只读 → 当前 `user_root` 逐条 upsert。
//!
//! 三个域互相独立、各自计数；单条失败只记 `failed` + warning，不中断其余条目。
//! 顺序固定为 **任务 → 对话 → Skill**：对话的 `thread_task_binding` 只在目标已有对应
//! 任务目录时才带过去，所以任务先落地。

use super::merge_assets::{merge_skills, merge_tasks};
use super::merge_threads::merge_conversations;
use super::scan::open_read_only;
use super::{codes, RecoveryMergeOptions, RecoveryMergeReport};
use crate::commands::error::SerializableError;
use crate::state::paths::CACHE;
use crate::storage::db::{open_user_db, USER_DB_FILE};
use rusqlite::Connection;
use std::path::{Path, PathBuf};

/// 源库快照落在当前账号缓存目录下的子段；合并结束即删。
const SNAPSHOT_DIR: &str = "data_recovery";

/// Snapshot the selected target domains before apply. The caller owns the
/// destination lifecycle and only records it in the journal after this returns.
pub(super) fn create_target_snapshot(
    target_root: &Path,
    snapshot_root: &Path,
    inputs: &[PathBuf],
) -> Result<(), String> {
    if snapshot_root.exists() {
        std::fs::remove_dir_all(snapshot_root)
            .map_err(|error| format!("remove incomplete target snapshot: {error}"))?;
    }
    std::fs::create_dir_all(snapshot_root)
        .map_err(|error| format!("create target snapshot: {error}"))?;
    for relative in inputs {
        if relative == Path::new(USER_DB_FILE)
            || relative == Path::new(&format!("{USER_DB_FILE}-wal"))
        {
            continue;
        }
        let source = target_root.join(relative);
        if !source.exists() {
            continue;
        }
        let destination = snapshot_root.join(relative);
        if source.is_file() && source.extension().and_then(|value| value.to_str()) == Some("db") {
            snapshot_sqlite_file(&source, &destination)?;
        } else {
            copy_tree_snapshot(&source, &destination)?;
        }
    }
    let target_db = target_root.join(USER_DB_FILE);
    if target_db.exists() {
        let conn = open_user_db(target_root)
            .map_err(|error| format!("open target database for snapshot: {error}"))?;
        let snapshot_db = snapshot_root.join(USER_DB_FILE);
        let snapshot_path = snapshot_db.to_string_lossy().replace('\\', "/");
        conn.execute("VACUUM INTO ?1", [snapshot_path.as_str()])
            .map_err(|error| format!("snapshot target user.db: {error}"))?;
        std::fs::OpenOptions::new()
            .write(true)
            .open(&snapshot_db)
            .and_then(|file| file.sync_all())
            .map_err(|error| format!("flush target database snapshot: {error}"))?;
    }
    Ok(())
}

pub(super) fn restore_target_snapshot(
    target_root: &Path,
    snapshot_root: &Path,
    inputs: &[PathBuf],
) -> Result<(), String> {
    if !snapshot_root.is_dir() {
        return Err("target snapshot directory is missing".to_owned());
    }
    // 下面要删掉并覆盖 user.db / -wal / -shm：池里的连接开着时 Windows 删不掉，且会读到旧文件。
    crate::storage::db::user_db_pool::evict(target_root);
    let mut paths = inputs.to_vec();
    for database in inputs
        .iter()
        .filter(|path| path.extension().and_then(|extension| extension.to_str()) == Some("db"))
    {
        paths.push(PathBuf::from(format!("{}-wal", database.to_string_lossy())));
        paths.push(PathBuf::from(format!("{}-shm", database.to_string_lossy())));
    }
    paths.push(PathBuf::from(USER_DB_FILE));
    paths.push(PathBuf::from(format!("{USER_DB_FILE}-wal")));
    paths.push(PathBuf::from(format!("{USER_DB_FILE}-shm")));
    paths.sort();
    paths.dedup();
    for relative in paths {
        let target = target_root.join(&relative);
        let snapshot = snapshot_root.join(&relative);
        if target.is_dir() {
            std::fs::remove_dir_all(&target)
                .map_err(|error| format!("remove recovery target directory: {error}"))?;
        } else if target.exists() {
            std::fs::remove_file(&target)
                .map_err(|error| format!("remove recovery target file: {error}"))?;
        }
        if snapshot.exists() {
            copy_tree_snapshot(&snapshot, &target)?;
        }
    }
    // `issues.db` 可能刚被整文件换掉：本进程的「已迁移」标记作废，下次开库重新迁移、补列。
    crate::issues::store::forget_verified(target_root);
    Ok(())
}

pub(super) fn snapshot_sqlite_file(source: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("create SQLite snapshot parent: {error}"))?;
    }
    let source = Connection::open_with_flags(
        source,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
            | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX
            | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|error| format!("open SQLite snapshot source: {error}"))?;
    let integrity: String = source
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|error| format!("verify SQLite snapshot source: {error}"))?;
    if integrity != "ok" {
        return Err(format!(
            "SQLite snapshot source failed integrity check: {integrity}"
        ));
    }
    let target_path = target.to_string_lossy().replace('\\', "/");
    source
        .execute("VACUUM INTO ?1", [target_path.as_str()])
        .map_err(|error| format!("snapshot SQLite database: {error}"))?;
    std::fs::OpenOptions::new()
        .write(true)
        .open(target)
        .and_then(|file| file.sync_all())
        .map_err(|error| format!("flush SQLite snapshot: {error}"))
}

fn copy_tree_snapshot(source: &Path, target: &Path) -> Result<(), String> {
    let metadata = std::fs::symlink_metadata(source)
        .map_err(|error| format!("read target snapshot metadata: {error}"))?;
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "target snapshot refuses symlink: {}",
            source.display()
        ));
    }
    if metadata.is_dir() {
        std::fs::create_dir_all(target)
            .map_err(|error| format!("create target snapshot directory: {error}"))?;
        let mut entries = std::fs::read_dir(source)
            .map_err(|error| format!("read target snapshot directory: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("read target snapshot entry: {error}"))?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            copy_tree_snapshot(&entry.path(), &target.join(entry.file_name()))?;
        }
    } else if metadata.is_file() {
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("create target snapshot parent: {error}"))?;
        }
        std::fs::copy(source, target)
            .map_err(|error| format!("copy target snapshot file: {error}"))?;
        std::fs::OpenOptions::new()
            .write(true)
            .open(target)
            .and_then(|file| file.sync_all())
            .map_err(|error| format!("flush target snapshot file: {error}"))?;
    }
    Ok(())
}

pub(super) fn merge_source(
    source_root: &Path,
    target_root: &Path,
    options: RecoveryMergeOptions,
) -> Result<RecoveryMergeReport, SerializableError> {
    let mut report = RecoveryMergeReport::default();
    let target = open_user_db(target_root).map_err(|e| {
        SerializableError::new(codes::TARGET_DB_FAILED, format!("open target user.db: {e}"))
    })?;

    // 源库快照只在需要读 DB 的域（对话 / Skill 注册表）时才做。
    let snapshot = if options.conversations || options.skills {
        SourceSnapshot::create(source_root, target_root)
            .map_err(|error| SerializableError::new(codes::SOURCE_DB_UNREADABLE, error))?
    } else {
        None
    };
    let source_db = snapshot.as_ref().map(SourceSnapshot::conn);

    if options.tasks {
        merge_tasks(source_root, target_root, &mut report);
    }
    if options.conversations {
        match source_db {
            Some(source) => {
                merge_conversations(source, source_root, &target, target_root, &mut report)
            }
            None => report
                .warnings
                .push("source directory has no user.db; no conversations to merge".to_owned()),
        }
    }
    if options.skills {
        merge_skills(source_db, source_root, target_root, &mut report);
    }

    drop(snapshot);
    Ok(report)
}

// ───────────────────────── 源库快照 ─────────────────────────

pub(super) struct SourceSnapshot {
    /// `Option` 只为了在 `Drop` 里先关连接再删目录（Windows 下句柄未释放删不掉文件）。
    conn: Option<Connection>,
    dir: PathBuf,
}

impl SourceSnapshot {
    /// `VACUUM INTO` 一份一致快照并跑迁移链；源目录没有 `user.db` 时返回 `Ok(None)`。
    pub(super) fn create(source_root: &Path, target_root: &Path) -> Result<Option<Self>, String> {
        let source_db = source_root.join(USER_DB_FILE);
        let Some(read_only) = open_read_only(&source_db) else {
            return Ok(None);
        };
        let dir = target_root
            .join(CACHE)
            .join(SNAPSHOT_DIR)
            .join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&dir).map_err(|e| format!("create snapshot dir: {e}"))?;
        let snapshot_db = dir.join(USER_DB_FILE);
        let snapshot_path = snapshot_db.to_string_lossy().replace('\\', "/");
        if let Err(error) = read_only.execute("VACUUM INTO ?1", [snapshot_path.as_str()]) {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(format!("snapshot source user.db: {error}"));
        }
        drop(read_only);
        match crate::storage::db::open_user_db_copy(&dir) {
            Ok(conn) => Ok(Some(Self {
                conn: Some(conn),
                dir,
            })),
            Err(error) => {
                let _ = std::fs::remove_dir_all(&dir);
                Err(format!("migrate source snapshot: {error}"))
            }
        }
    }

    pub(super) fn conn(&self) -> &Connection {
        self.conn
            .as_ref()
            .expect("snapshot connection is only taken in Drop")
    }
}

impl Drop for SourceSnapshot {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() {
            let _ = conn.close();
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

// ───────────────────────── 文件树 ─────────────────────────

/// 递归复制 `from` → `to`，**只补目标缺失的文件**，已有文件原样保留。返回复制的文件数。
pub(super) fn copy_missing_tree(from: &Path, to: &Path) -> std::io::Result<u64> {
    std::fs::create_dir_all(to)?;
    let mut copied = 0u64;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let destination = to.join(entry.file_name());
        if file_type.is_dir() {
            copied += copy_missing_tree(&entry.path(), &destination)?;
        } else if file_type.is_file() {
            if destination.exists() {
                continue;
            }
            std::fs::copy(entry.path(), &destination)?;
            copied += 1;
        }
        // symlink / 其它类型：用户容器里不应出现，跳过而不是跟随。
    }
    Ok(copied)
}

#[derive(Default)]
pub(super) struct TreeMergeCounts {
    pub imported: u32,
    pub skipped: u32,
    pub conflicted: u32,
}

/// Merge a managed tree without overwriting target bytes.
pub(super) fn merge_managed_tree(
    from: &Path,
    to: &Path,
    counts: &mut TreeMergeCounts,
) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    let mut entries = std::fs::read_dir(from)?.collect::<Result<Vec<_>, _>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let file_type = entry.file_type()?;
        let destination = to.join(entry.file_name());
        if file_type.is_symlink() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "managed recovery refuses symlink",
            ));
        }
        if file_type.is_dir() {
            merge_managed_tree(&entry.path(), &destination, counts)?;
        } else if file_type.is_file() {
            if !destination.exists() {
                std::fs::copy(entry.path(), &destination)?;
                std::fs::OpenOptions::new()
                    .write(true)
                    .open(&destination)?
                    .sync_all()?;
                counts.imported = counts.imported.saturating_add(1);
            } else if std::fs::read(entry.path())? == std::fs::read(&destination)? {
                counts.skipped = counts.skipped.saturating_add(1);
            } else {
                counts.conflicted = counts.conflicted.saturating_add(1);
            }
        }
    }
    Ok(())
}
