//! 会转换已有数据的 schema 升级前，给库留一份一致快照；新版本稳定运行一段时间后再删。
//!
//! - 快照用 SQLite 在线备份接口分步复制（经源连接读取，含 WAL 里尚未 checkpoint 的内容），
//!   每步上报进度；先写临时名、`quick_check` 通过再改名，半截文件不会被当成备份。
//!   快照失败时不升级：错误返回给开库调用方，库保持原版本。
//! - 保留期：新版本成功开库 [`KEEP_LAUNCHES`] 次（每个进程只记一次，生成快照的那个进程不算）
//!   且距生成满 [`KEEP_MS`] 后才删除。期间想回退旧版本，用快照替换 `user.db` 即可。
//!   `issues.db` 也用同一目录与清单（文件名以库名开头，互不冲突）。
//! - 清单 `manifest.json` 记录每份快照的来源版本、生成时间和已计的启动次数。

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// 快照目录（位于库文件所在目录下）。
pub const UPGRADE_BACKUPS_DIR: &str = "upgrade_backups";
const MANIFEST_FILE: &str = "manifest.json";
pub(super) const KEEP_LAUNCHES: u32 = 3;
pub(super) const KEEP_MS: i64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct BackupEntry {
    pub file: String,
    pub from_version: u32,
    pub to_version: u32,
    pub created_at_ms: i64,
    pub launches: u32,
}

fn manifest_lock() -> &'static Mutex<HashSet<PathBuf>> {
    static COUNTED: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    COUNTED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn io_error(context: &str, error: impl std::fmt::Display) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CANTOPEN),
        Some(format!("UPGRADE_BACKUP_FAILED: {context}: {error}")),
    )
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 从 `from` 升到 `to` 是否经过会转换已有数据的版本。全新库（`from == 0`）没有可备份的内容。
pub(super) fn needs_backup(from: u32, to: u32, converting_versions: &[u32]) -> bool {
    from > 0
        && converting_versions
            .iter()
            .any(|version| from < *version && *version <= to)
}

pub(super) fn read_manifest(dir: &Path) -> Vec<BackupEntry> {
    std::fs::read(dir.join(MANIFEST_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_manifest(dir: &Path, entries: &[BackupEntry]) -> std::io::Result<()> {
    let temp = dir.join(format!("{MANIFEST_FILE}.tmp"));
    std::fs::write(&temp, serde_json::to_vec_pretty(entries)?)?;
    std::fs::rename(temp, dir.join(MANIFEST_FILE))
}

/// 升级前快照：成功返回快照路径；任何失败都返回错误，调用方据此放弃本次升级。
pub(crate) fn snapshot(
    conn: &Connection,
    dir: &Path,
    db_file_name: &str,
    from_version: u32,
    to_version: u32,
) -> rusqlite::Result<PathBuf> {
    let mut counted = manifest_lock()
        .lock()
        .map_err(|_| io_error("manifest lock", "poisoned"))?;
    std::fs::create_dir_all(dir).map_err(|e| io_error("create dir", e))?;
    let created_at_ms = now_ms();
    let file = format!("{db_file_name}.v{from_version}-to-v{to_version}.{created_at_ms}.bak");
    let target = dir.join(&file);
    let partial = dir.join(format!("{file}.partial"));
    let _ = std::fs::remove_file(&partial);
    if let Err(error) = copy_and_verify(conn, &partial) {
        let _ = std::fs::remove_file(&partial);
        return Err(error);
    }
    std::fs::rename(&partial, &target).map_err(|e| io_error("finalize snapshot", e))?;
    let mut entries = read_manifest(dir);
    entries.push(BackupEntry {
        file,
        from_version,
        to_version,
        created_at_ms,
        launches: 0,
    });
    write_manifest(dir, &entries).map_err(|e| io_error("write manifest", e))?;
    counted.insert(dir.to_path_buf());
    super::upgrade_progress::report(super::upgrade_progress::StorageUpgradePhase::Convert, 0, 0);
    tracing::info!(path = %target.display(), from_version, to_version, "pre-upgrade snapshot created");
    Ok(target)
}

const BACKUP_PAGES_PER_STEP: std::os::raw::c_int = 256;

fn report_backup(progress: rusqlite::backup::Progress) {
    let total = progress.pagecount.max(0) as u64;
    let done = total.saturating_sub(progress.remaining.max(0) as u64);
    super::upgrade_progress::report(
        super::upgrade_progress::StorageUpgradePhase::Backup,
        done,
        total,
    );
}

/// 分步复制到 `partial` 并校验；快照改为单文件（非 WAL），便于直接拿去替换。
fn copy_and_verify(conn: &Connection, partial: &Path) -> rusqlite::Result<()> {
    // FTS5 的完整性检查需要写权限，快照是刚生成的私有文件，用读写方式打开。
    let mut copy = Connection::open(partial).map_err(|e| io_error("open snapshot", e))?;
    rusqlite::backup::Backup::new(conn, &mut copy)
        .and_then(|backup| {
            backup.run_to_completion(
                BACKUP_PAGES_PER_STEP,
                std::time::Duration::ZERO,
                Some(report_backup),
            )
        })
        .map_err(|e| io_error("copy", e))?;
    copy.pragma_update_and_check(None, "journal_mode", "DELETE", |row| {
        row.get::<_, String>(0)
    })
    .map_err(|e| io_error("journal mode", e))?;
    let check: String = copy
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(|e| io_error("verify snapshot", e))?;
    if check != "ok" {
        return Err(io_error("verify snapshot", check));
    }
    copy.close().map_err(|(_, e)| io_error("close snapshot", e))
}

/// 记一次成功启动（每个进程每个目录只记一次），并删除已过保留期的快照。尽力而为：失败只记日志。
pub(crate) fn record_launch(dir: &Path) {
    let Ok(mut counted) = manifest_lock().lock() else {
        return;
    };
    if !counted.insert(dir.to_path_buf()) || !dir.join(MANIFEST_FILE).exists() {
        return;
    }
    if let Err(error) = record_launch_at(dir, now_ms()) {
        tracing::warn!(dir = %dir.display(), %error, "upgrade backup retention update failed");
    }
}

pub(super) fn record_launch_at(dir: &Path, now_ms: i64) -> std::io::Result<()> {
    let mut kept = Vec::new();
    for mut entry in read_manifest(dir) {
        entry.launches = entry.launches.saturating_add(1);
        let expired = entry.launches >= KEEP_LAUNCHES && now_ms - entry.created_at_ms >= KEEP_MS;
        if !expired {
            kept.push(entry);
            continue;
        }
        match std::fs::remove_file(dir.join(&entry.file)) {
            Ok(()) => {
                tracing::info!(file = %entry.file, "pre-upgrade snapshot expired and removed")
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(file = %entry.file, %error, "pre-upgrade snapshot removal failed");
                kept.push(entry);
            }
        }
    }
    write_manifest(dir, &kept)
}

#[cfg(test)]
#[path = "upgrade_backup_tests.rs"]
mod tests;
