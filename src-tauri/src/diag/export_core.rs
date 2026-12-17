//! 日志包导出的核心（不弹对话框、不依赖 tauri）：图形版「打包日志」（[`super::export`]）、
//! 终端桥 `diag.log_bundle` 与 `stabledge-host --log-bundle`（[`super::cli`]）共用。
//!
//! 只读日志目录与崩溃目录，写一个 zip；不联网、不上传。同步函数，调用方自己放后台线程。

use std::path::{Path, PathBuf};

use super::bundle::{write_bundle, BundleSources, LogBundleResult};
use super::codes::DIAG_BUNDLE_WRITE_FAILED;
use super::constants::{
    BUNDLE_DEFAULT_SUBDIR, BUNDLE_EXTENSION, BUNDLE_FILE_PREFIX, BUNDLE_FILE_STAMP_FORMAT,
    TERMINAL_HOST_PRODUCT_NAME,
};
use super::env;
use crate::commands::error::{CommandResult, SerializableError};

const LOG_TARGET: &str = "stabledge::diag";

/// 写进 `environment.json` 的程序身份。
#[derive(Debug, Clone)]
pub struct BundleIdentity {
    pub app_version: String,
    pub product_name: String,
    /// 当前账号容器根目录，只用来读预览残留标记；拿不到（宿主没起、离线打包）时为 `None`。
    pub user_root: Option<PathBuf>,
}

impl BundleIdentity {
    /// 没有 Tauri package info 时（终端桥 `diag.log_bundle`）的身份：纯终端宿主记
    /// `stabledge-host`，图形版记产品目录名（与 productName 同值）。
    pub fn without_package(user_root: Option<PathBuf>) -> Self {
        let product_name = if crate::host::role::is_terminal_host() {
            TERMINAL_HOST_PRODUCT_NAME
        } else {
            crate::crash::paths::PRODUCT_DIR
        };
        Self {
            app_version: env!("CARGO_PKG_VERSION").to_owned(),
            product_name: product_name.to_owned(),
            user_root,
        }
    }
}

/// 没给目录时的默认位置：`<日志目录>/bundles`。
pub fn default_dir() -> PathBuf {
    crate::observability::logs_dir().join(BUNDLE_DEFAULT_SUBDIR)
}

/// 目标目录为什么用不了。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DirProblem {
    /// 给的不是已存在的绝对路径目录。
    Invalid,
    /// 默认目录建不出来（`message` 为系统错误，可能含路径，只进日志）。
    CreateFailed(String),
}

/// 目标目录：给了就必须是已存在的绝对路径目录；没给用 [`default_dir`]（不存在就建）。
pub fn resolve_dir(requested: Option<&Path>) -> Result<PathBuf, DirProblem> {
    match requested {
        Some(dir) if dir.is_absolute() && dir.is_dir() => Ok(dir.to_path_buf()),
        Some(_) => Err(DirProblem::Invalid),
        None => {
            let dir = default_dir();
            std::fs::create_dir_all(&dir).map_err(|e| DirProblem::CreateFailed(e.to_string()))?;
            Ok(dir)
        }
    }
}

/// 在 `dir` 里按时间戳起名写日志包；`dir` 须已存在。
pub fn export_to_dir(dir: &Path, identity: &BundleIdentity) -> CommandResult<LogBundleResult> {
    export_to_file(dir.join(default_file_name(&chrono::Local::now())), identity)
}

/// 写到指定文件（没有扩展名时补 `.zip`）。
pub fn export_to_file(dest: PathBuf, identity: &BundleIdentity) -> CommandResult<LogBundleResult> {
    let dest = with_zip_extension(dest);
    let generated_at = crate::crash::exit_record::now_rfc3339();
    let environment =
        env::environment(&identity.app_version, &identity.product_name, &generated_at);
    let environment_json = serde_json::to_string_pretty(&environment)
        .map_err(|e| SerializableError::new(DIAG_BUNDLE_WRITE_FAILED, e.to_string()))?;
    let logs_dir = crate::observability::logs_dir();
    let sources = BundleSources {
        crash_dir: logs_dir.join(crate::crash::paths::CRASH),
        logs_dir,
        user_root: identity.user_root.clone(),
    };
    let result = write_bundle(&sources, &environment_json, &dest).map_err(|e| {
        tracing::warn!(target: LOG_TARGET, error = %e, "write log bundle failed");
        SerializableError::new(DIAG_BUNDLE_WRITE_FAILED, e.to_string())
    })?;
    tracing::info!(
        target: LOG_TARGET,
        files = result.files.len(),
        total_bytes = result.total_bytes,
        truncated = result.truncated,
        "log bundle written"
    );
    Ok(result)
}

/// 默认文件名 `stabledge-logs-<本地时间>.zip`。
pub(super) fn default_file_name(now: &chrono::DateTime<chrono::Local>) -> String {
    format!(
        "{BUNDLE_FILE_PREFIX}{}.{BUNDLE_EXTENSION}",
        now.format(BUNDLE_FILE_STAMP_FORMAT)
    )
}

/// 用户输入的文件名没有扩展名时补 `.zip`。
pub(super) fn with_zip_extension(path: PathBuf) -> PathBuf {
    if path.extension().is_some() {
        path
    } else {
        path.with_extension(BUNDLE_EXTENSION)
    }
}

#[cfg(test)]
#[path = "export_core_tests.rs"]
mod tests;
