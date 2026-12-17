//! 启动失败页的两条本地自救动作：打开数据目录、只重置界面偏好。
//!
//! 两条都**不依赖 `AppState`**（失败页出现时它没建起来），也不收前端传来的路径：
//!
//! - 数据目录取 [`crate::storage::data_root::config_dir`]：`AppState::initialize`
//!   （`state/initialize.rs`，`config_dir_override.unwrap_or_else(data_root::config_dir)`）
//!   在 setup 里用的就是它；`crash::hook::config_dir` 只是转发同一个函数。只打开、不写入。
//! - `ui_prefs.db` 的位置取 [`ui_prefs_db_path`]：`ui_preferences::open_db`
//!   迁移失败时记下的路径。只在本次启动失败码是 `UI_PREF_SCHEMA_MIGRATION_FAILED` 时执行，
//!   按 `data-lifecycle.md §6.2` 改名备份（`ui_prefs.db.bak-<YYYYMMDD-HHMMSS>`），不删除任何文件。

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::Serialize;
use specta::Type;

use super::codes::{
    DIAGNOSTICS_DATA_DIR_OPEN_FAILED, DIAGNOSTICS_UI_PREFS_RESET_FAILED,
    DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED,
};
use crate::commands::error::SerializableError;
use crate::commands::ui_preferences::{codes as ui_pref_codes, UI_PREFS_DB_FILE};

/// 备份文件名里 `ui_prefs.db` 后面接的标记。
const BACKUP_MARKER: &str = ".bak-";
/// 时间戳格式（本地时间）：`20261130-081200`。
const BACKUP_STAMP_FORMAT: &str = "%Y%m%d-%H%M%S";
/// 与数据库同名、要一起改名的 SQLite 附属文件。`-journal` 也算：留下热日志会被新库回放。
const SQLITE_COMPANION_SUFFIXES: [&str; 3] = ["-wal", "-shm", "-journal"];
/// 同一秒内目标已存在时追加 `-2`、`-3`…，最多试到这里。
const MAX_BACKUP_SEQUENCE: u32 = 999;

/// `ui_prefs.db` 迁移失败时的绝对路径（首条为准）。启动失败页「只重置界面偏好」拿不到 `AppState`
/// （也就拿不到 `user_root`），只认这里记下的路径，不收前端路径。
/// 写入点：`commands::ui_preferences::open_db` 的 `UI_PREF_SCHEMA_MIGRATION_FAILED` 抛出处。
static UI_PREFS_DB_PATH: OnceLock<PathBuf> = OnceLock::new();

/// 记下迁移失败的 `ui_prefs.db` 路径；只保留首条。重置命令另外要求启动失败码是
/// `UI_PREF_SCHEMA_MIGRATION_FAILED` 才会用它，正常运行时记下的路径不会被动。
pub fn record_ui_prefs_db_path(path: &Path) {
    let _ = UI_PREFS_DB_PATH.set(path.to_path_buf());
}

/// [`record_ui_prefs_db_path`] 记下的路径（若有）；不依赖 `AppState`。
pub fn ui_prefs_db_path() -> Option<PathBuf> {
    UI_PREFS_DB_PATH.get().cloned()
}

/// 「只重置界面偏好」的结果：主库改名后的绝对路径，前端照原样显示给用户。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UiPrefsResetResult {
    pub backup_path: String,
}

/// 失败页「打开数据目录」打开的目录：与 setup 初始化 `AppState` 用的同一个 `<config_dir>`。
pub fn data_dir() -> PathBuf {
    crate::storage::data_root::config_dir()
}

/// 用系统文件管理器打开 [`data_dir`]。
pub fn open_data_dir() -> Result<(), SerializableError> {
    open_dir_with(&data_dir(), launch_file_manager)
}

/// 只读检查目录存在后交给 `launch`；不创建目录（不存在时 explorer 会静默打开「文档」）。
pub(crate) fn open_dir_with<F>(dir: &Path, launch: F) -> Result<(), SerializableError>
where
    F: FnOnce(&Path) -> io::Result<()>,
{
    if !dir.is_dir() {
        return Err(SerializableError::new(
            DIAGNOSTICS_DATA_DIR_OPEN_FAILED,
            format!("数据目录不存在: {}", dir.display()),
        ));
    }
    launch(dir).map_err(|e| {
        SerializableError::new(
            DIAGNOSTICS_DATA_DIR_OPEN_FAILED,
            format!("打开数据目录失败: {e}"),
        )
    })
}

#[cfg(target_os = "windows")]
fn launch_file_manager(dir: &Path) -> io::Result<()> {
    use std::os::windows::process::CommandExt;

    let mut cmd = std::process::Command::new("explorer");
    // 与 `fs_reveal_in_explorer` 同法：explorer 自己解析原始命令行，路径单独加引号并剥掉 `\\?\`。
    let external = crate::security::path_norm::external_string(dir);
    cmd.raw_arg(format!("\"{external}\""));
    crate::process::no_window::apply_std(&mut cmd);
    cmd.spawn()?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn launch_file_manager(dir: &Path) -> io::Result<()> {
    crate::security::open_path(dir)
}

/// 「只重置界面偏好」：读进程级启动失败快照与记下的 `ui_prefs.db` 路径后改名备份。
pub fn reset_ui_prefs() -> Result<UiPrefsResetResult, SerializableError> {
    let failure_code = crate::observability::startup_failure_snapshot().map(|f| f.code);
    let db_path = ui_prefs_db_path();
    let stamp = chrono::Local::now().format(BACKUP_STAMP_FORMAT).to_string();
    reset_ui_prefs_at(failure_code.as_deref(), db_path.as_deref(), &stamp)
}

/// 可测入口：`failure_code` / `db_path` 由调用方给，生产取进程级快照。
pub(crate) fn reset_ui_prefs_at(
    failure_code: Option<&str>,
    db_path: Option<&Path>,
    stamp: &str,
) -> Result<UiPrefsResetResult, SerializableError> {
    if failure_code != Some(ui_pref_codes::SCHEMA_MIGRATION_FAILED) {
        return Err(not_allowed("本次启动失败不是界面偏好升级失败"));
    }
    let db_path = db_path.ok_or_else(|| not_allowed("宿主没有记下界面偏好数据库的位置"))?;
    if db_path.file_name() != Some(OsStr::new(UI_PREFS_DB_FILE)) {
        return Err(not_allowed("记下的路径不是界面偏好数据库"));
    }
    if !db_path.is_file() {
        return Err(reset_failed(format!(
            "界面偏好数据库不存在: {}",
            db_path.display()
        )));
    }
    let backup = free_backup_path(db_path, stamp)?;
    rename_with_companions(db_path, &backup)?;
    Ok(UiPrefsResetResult {
        backup_path: crate::security::path_norm::external_string(&backup),
    })
}

/// `ui_prefs.db.bak-<stamp>`，主库或任一附属文件的目标已存在时依次追加 `-2`、`-3`…。
fn free_backup_path(db_path: &Path, stamp: &str) -> Result<PathBuf, SerializableError> {
    for seq in 1..=MAX_BACKUP_SEQUENCE {
        let mut suffix = format!("{BACKUP_MARKER}{stamp}");
        if seq > 1 {
            suffix.push_str(&format!("-{seq}"));
        }
        let candidate = with_suffix(db_path, &suffix);
        let taken = candidate.exists()
            || SQLITE_COMPANION_SUFFIXES
                .iter()
                .any(|companion| with_suffix(&candidate, companion).exists());
        if !taken {
            return Ok(candidate);
        }
    }
    Err(reset_failed(format!(
        "备份文件名已用尽: {}",
        db_path.display()
    )))
}

/// 先改附属文件、最后改主库：主库没改走之前，新库不会和旧日志配对。任一步失败就把已改的尽量改回。
fn rename_with_companions(db_path: &Path, backup: &Path) -> Result<(), SerializableError> {
    let mut moves: Vec<(PathBuf, PathBuf)> = SQLITE_COMPANION_SUFFIXES
        .iter()
        .map(|companion| {
            (
                with_suffix(db_path, companion),
                with_suffix(backup, companion),
            )
        })
        .filter(|(from, _)| from.exists())
        .collect();
    moves.push((db_path.to_path_buf(), backup.to_path_buf()));

    let mut done: Vec<&(PathBuf, PathBuf)> = Vec::with_capacity(moves.len());
    for pair in &moves {
        let (from, to) = pair;
        if let Err(error) = std::fs::rename(from, to) {
            for (undo_from, undo_to) in done.iter().rev() {
                if let Err(undo) = std::fs::rename(undo_to, undo_from) {
                    tracing::warn!(
                        target: "stabledge::diagnostics",
                        from = %undo_to.display(),
                        error = %undo,
                        "ui prefs reset rollback failed"
                    );
                }
            }
            return Err(reset_failed(format!(
                "改名 {} 失败: {error}",
                from.display()
            )));
        }
        done.push(pair);
    }
    Ok(())
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut raw: OsString = path.as_os_str().to_owned();
    raw.push(suffix);
    PathBuf::from(raw)
}

fn not_allowed(message: &str) -> SerializableError {
    SerializableError::new(DIAGNOSTICS_UI_PREFS_RESET_NOT_ALLOWED, message)
}

fn reset_failed(message: String) -> SerializableError {
    SerializableError::new(DIAGNOSTICS_UI_PREFS_RESET_FAILED, message)
}

#[cfg(test)]
#[path = "startup_recovery_tests.rs"]
mod tests;
