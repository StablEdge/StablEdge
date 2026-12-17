//! 清理 0.3.7～0.4.3 sidecar 遗留的调试日志 `debug-25576c.log`，随启动期数据升级执行。
//!
//! 旧 sidecar 的临时 trace 模块按 `Path(__file__).resolve().parents[5]` 落盘，没有开关，每次调用
//! 模型都追加。打包版 sidecar 是 PyInstaller 单文件（Windows / macOS 相同），模块解压在
//! `<临时目录>/_MEIxxxx/app/llm/proxy/`，往上 5 级正好是临时目录的父目录：Windows 默认为
//! `%LOCALAPPDATA%`，macOS 为 `$TMPDIR` 的上一级（`/var/folders/xx/yy/`）。sidecar 继承宿主环境，
//! 所以宿主 [`std::env::temp_dir`] 的父目录就是当时的落点；Windows 另认 `%LOCALAPPDATA%`，兼容改过
//! TEMP 的情况。
//!
//! 只删确切文件名、不通配不递归；删前确认是普通文件且开头是旧 trace 的 NDJSON，否则保留。
//! 文件可能有几个 GB，只读开头、直接删除。任何失败只记日志，不阻断升级。

use serde::Serialize;
use specta::Type;
use std::io::Read;
use std::path::{Path, PathBuf};

pub const LEGACY_DEBUG_LOG_FILE: &str = "debug-25576c.log";
const HEAD_PROBE_BYTES: u64 = 4096;
/// 旧 `_debug_log` 用 `json.dumps` 默认分隔符写出，`sessionId` 固定为第一个键。
const TRACE_LINE_PREFIX: &str = r#"{"sessionId": "25576c", "runId": "#;
const TRACE_REQUIRED_KEYS: [&str; 3] = [r#""hypothesisId": "#, r#""location": "#, r#""message": "#];
#[cfg(windows)]
const LOCAL_APP_DATA_ENV: &str = "LOCALAPPDATA";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LegacyLogCleanupOutcome {
    /// 所有候选位置都没有这个文件。
    NotFound,
    Removed,
    /// 找到同名文件但不是普通文件或内容对不上，保留不动。
    Kept,
    /// 找到了旧日志但读取或删除失败（被占用、没权限）。
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LegacyLogCleanup {
    pub outcome: LegacyLogCleanupOutcome,
    pub freed_bytes: u64,
}

/// 候选目录的类别，日志里只写类别不写完整路径。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyLogLocation {
    TempParent,
    LocalAppData,
}

impl LegacyLogLocation {
    fn label(self) -> &'static str {
        match self {
            Self::TempParent => "temp_parent",
            Self::LocalAppData => "local_app_data",
        }
    }
}

/// 启动期数据升级的第一步：候选位置有同名文件时进入 `Cleanup` 阶段，结果交给升级页；
/// 都没有时不进入，升级页保持原样。
pub fn clean_during_upgrade() {
    use crate::storage::db::upgrade_progress::{self, StorageUpgradePhase};
    let dirs = candidate_dirs();
    if !any_present(&dirs) {
        return;
    }
    upgrade_progress::report(StorageUpgradePhase::Cleanup, 0, 1);
    upgrade_progress::record_legacy_log_cleanup(clean_in(&dirs));
    upgrade_progress::report(StorageUpgradePhase::Cleanup, 1, 1);
}

/// 按 PyInstaller 解压位置推导出的候选目录（去重）。
pub fn candidate_dirs() -> Vec<(LegacyLogLocation, PathBuf)> {
    let mut dirs = Vec::new();
    if let Some(parent) = std::env::temp_dir().parent() {
        dirs.push((LegacyLogLocation::TempParent, parent.to_path_buf()));
    }
    #[cfg(windows)]
    if let Some(local) = std::env::var_os(LOCAL_APP_DATA_ENV).filter(|v| !v.is_empty()) {
        let local = PathBuf::from(local);
        if !dirs.iter().any(|(_, dir)| same_dir(dir, &local)) {
            dirs.push((LegacyLogLocation::LocalAppData, local));
        }
    }
    dirs
}

#[cfg(windows)]
fn same_dir(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a.as_os_str().eq_ignore_ascii_case(b.as_os_str()),
    }
}

/// 候选目录里是否有同名条目（不论类型），用来决定要不要在升级页显示这一步。
pub fn any_present(dirs: &[(LegacyLogLocation, PathBuf)]) -> bool {
    dirs.iter()
        .any(|(_, dir)| std::fs::symlink_metadata(dir.join(LEGACY_DEBUG_LOG_FILE)).is_ok())
}

/// 逐个候选目录清理，汇总结果：删掉任何一个就算 `Removed`，否则依次取 `Failed` / `Kept` / `NotFound`。
pub fn clean_in(dirs: &[(LegacyLogLocation, PathBuf)]) -> LegacyLogCleanup {
    let mut freed_bytes = 0u64;
    let mut outcomes = Vec::with_capacity(dirs.len());
    for (location, dir) in dirs {
        let (outcome, freed) = clean_one(&dir.join(LEGACY_DEBUG_LOG_FILE), *location);
        freed_bytes = freed_bytes.saturating_add(freed);
        outcomes.push(outcome);
    }
    let outcome = [
        LegacyLogCleanupOutcome::Removed,
        LegacyLogCleanupOutcome::Failed,
        LegacyLogCleanupOutcome::Kept,
    ]
    .into_iter()
    .find(|wanted| outcomes.contains(wanted))
    .unwrap_or(LegacyLogCleanupOutcome::NotFound);
    LegacyLogCleanup {
        outcome,
        freed_bytes,
    }
}

fn clean_one(path: &Path, location: LegacyLogLocation) -> (LegacyLogCleanupOutcome, u64) {
    let location = location.label();
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return (LegacyLogCleanupOutcome::NotFound, 0)
        }
        Err(error) => {
            tracing::warn!(location, %error, "legacy debug log probe failed");
            return (LegacyLogCleanupOutcome::Failed, 0);
        }
    };
    if !metadata.file_type().is_file() {
        tracing::info!(
            location,
            "legacy debug log name taken by a non-regular file; kept"
        );
        return (LegacyLogCleanupOutcome::Kept, 0);
    }
    let size = metadata.len();
    match read_head(path) {
        Ok(head) if looks_like_trace(&head) => {}
        Ok(_) => {
            tracing::info!(location, size, "file is not the legacy trace format; kept");
            return (LegacyLogCleanupOutcome::Kept, 0);
        }
        Err(error) => {
            tracing::warn!(location, size, %error, "legacy debug log read failed");
            return (LegacyLogCleanupOutcome::Failed, 0);
        }
    }
    match std::fs::remove_file(path) {
        Ok(()) => {
            tracing::info!(location, size, "legacy debug log removed");
            (LegacyLogCleanupOutcome::Removed, size)
        }
        Err(error) => {
            tracing::warn!(location, size, %error, "legacy debug log removal failed");
            (LegacyLogCleanupOutcome::Failed, 0)
        }
    }
}

fn read_head(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut head = Vec::new();
    std::fs::File::open(path)?
        .take(HEAD_PROBE_BYTES)
        .read_to_end(&mut head)?;
    Ok(head)
}

/// 第一行必须是旧 trace 记录：固定前缀 + 必有键。只看开头，长行被截断也不影响判断。
fn looks_like_trace(head: &[u8]) -> bool {
    let line = head.split(|byte| *byte == b'\n').next().unwrap_or_default();
    let line = String::from_utf8_lossy(line);
    line.starts_with(TRACE_LINE_PREFIX) && TRACE_REQUIRED_KEYS.iter().all(|key| line.contains(key))
}

#[cfg(test)]
#[path = "legacy_debug_log_tests.rs"]
mod tests;
