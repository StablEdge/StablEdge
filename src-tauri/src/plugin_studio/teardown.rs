//! 预览的统一清理：保留 id 名下的库行 → 锚点行 → 预览数据目录 → epoch 缓存目录。
//!
//! 每一步只针对保留 id 或预览缓存根之下的路径，绝不触及正式插件。某一步失败不影响
//! 后续步骤，最后返回第一个错误；重复清理是幂等的（不存在即成功）。

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};

use crate::plugin::layout::{self, STUDIO_PREVIEW_PLUGIN_ID};
use crate::plugin::purge_data::{purge_plugin_data_dir, purge_plugin_storage_rows};
use crate::plugin::registry_preview_anchor::remove_preview_anchor_at;
use crate::storage::db::user_schema::open_user_db;

use super::service::STUDIO_PREVIEW_FAILED;

/// `<user_root>/cache/` 下存放所有预览 epoch 的目录名。
pub(super) const PREVIEW_CACHE_DIR: &str = "studio-preview";

/// `purge_plugin_storage_rows` 之外、可能出现保留 id 行的表。Worker 相关四张表没有
/// 外键，删锚点不会级联；其余几张有外键，但外键未生效时同样不会级联，所以一并显式删。
const EXTRA_PREVIEW_TABLES: [&str; 9] = [
    "plugin_worker_runtime",
    "plugin_worker_audit",
    "plugin_worker_grant",
    "plugin_worker_resolution",
    "plugin_permission",
    "plugin_source",
    "plugin_sync_job",
    "plugin_schedule",
    "plugin_event_channel",
];

pub(super) fn preview_cache_root(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::state::paths::CACHE)
        .join(PREVIEW_CACHE_DIR)
}

/// 统一清理里的一步。`as_str` 是写进日志与残留标记的固定名，不含路径。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TeardownStep {
    /// 保留 id 在 `user.db` 里的库行，分两个事务：`purge_plugin_storage_rows` 一个，
    /// `EXTRA_PREVIEW_TABLES` 另一个；任一段失败都记在这一步，不再细分到表。
    Rows,
    Anchor,
    DataDir,
    EpochCache,
    CacheRoot,
}

impl TeardownStep {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Rows => "preview_rows",
            Self::Anchor => "preview_anchor",
            Self::DataDir => "preview_data_dir",
            Self::EpochCache => "preview_epoch_cache",
            Self::CacheRoot => "preview_cache_root",
        }
    }
}

/// 一次清理的结果：每步失败照做后续，记下失败的步骤与第一个错误。
#[derive(Debug, Default)]
pub(super) struct TeardownReport {
    failed_steps: Vec<TeardownStep>,
    first_error: Option<String>,
}

impl TeardownReport {
    pub(super) fn record(&mut self, step: TeardownStep, result: Result<(), String>) {
        let Err(error) = result else {
            return;
        };
        tracing::warn!(
            step = step.as_str(),
            error = %error,
            "plugin_studio.preview_teardown_step_failed"
        );
        if !self.failed_steps.contains(&step) {
            self.failed_steps.push(step);
        }
        if self.first_error.is_none() {
            self.first_error = Some(error);
        }
    }

    pub(super) fn merge(&mut self, other: TeardownReport) {
        for step in other.failed_steps {
            if !self.failed_steps.contains(&step) {
                self.failed_steps.push(step);
            }
        }
        if self.first_error.is_none() {
            self.first_error = other.first_error;
        }
    }

    pub(super) fn is_clean(&self) -> bool {
        self.first_error.is_none()
    }

    pub(super) fn step_names(&self) -> Vec<&'static str> {
        self.failed_steps.iter().map(|step| step.as_str()).collect()
    }

    pub(super) fn into_result(self) -> Result<(), String> {
        self.first_error.map_or(Ok(()), Err)
    }
}

/// 清掉保留 id 的全部痕迹；`epoch_root` 为 `None` 时只清库行、锚点与数据目录（崩溃后清扫用）。
/// 生产代码要逐步结果，走 [`teardown_report`]；这里只是测试用的合并结果。
#[cfg(test)]
pub(super) fn teardown(
    user_root: &Path,
    data_root: &Path,
    epoch_root: Option<&Path>,
) -> Result<(), String> {
    teardown_report(user_root, data_root, epoch_root).into_result()
}

/// 同 [`teardown`]，但保留逐步结果，供需要知道哪一步失败的调用方使用。
pub(super) fn teardown_report(
    user_root: &Path,
    data_root: &Path,
    epoch_root: Option<&Path>,
) -> TeardownReport {
    let mut report = TeardownReport::default();
    report.record(TeardownStep::Rows, purge_preview_rows(user_root));
    report.record(
        TeardownStep::Anchor,
        remove_preview_anchor_at(user_root)
            .map(|_| ())
            .map_err(teardown_error),
    );
    report.record(TeardownStep::DataDir, remove_preview_data_dir(data_root));
    if let Some(epoch_root) = epoch_root {
        report.record(
            TeardownStep::EpochCache,
            remove_epoch_root(user_root, epoch_root),
        );
    }
    report
}

/// 按账号清掉保留 id 的全部残留：[`teardown_report`]（库行、锚点、数据目录）再加整个预览缓存根。
/// 不看有没有活动预览，由调用方决定能不能清；崩溃清扫与切账号共用。各步失败照做后续。
pub(super) async fn purge_account_residue(user_root: &Path, data_root: &Path) -> TeardownReport {
    let mut report = teardown_report(user_root, data_root, None);
    let cache = match tokio::fs::remove_dir_all(preview_cache_root(user_root)).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(teardown_error(error)),
    };
    report.record(TeardownStep::CacheRoot, cache);
    report
}

#[cfg(test)]
thread_local! {
    /// 仅测试：置位后本线程下一次库行清理直接失败（只生效一次），用来确定性地验证
    /// 「一步失败、其余步骤照做、返回第一个错误」与下次清扫兜底。
    pub(super) static FAIL_NEXT_ROW_PURGE: std::cell::Cell<bool> =
        const { std::cell::Cell::new(false) };
}

#[cfg(test)]
fn injected_row_purge_failure() -> bool {
    FAIL_NEXT_ROW_PURGE.with(|flag| flag.replace(false))
}

#[cfg(not(test))]
fn injected_row_purge_failure() -> bool {
    false
}

fn purge_preview_rows(user_root: &Path) -> Result<(), String> {
    if injected_row_purge_failure() {
        return Err(teardown_error("injected row purge failure"));
    }
    let mut conn = open_user_db(user_root).map_err(teardown_error)?;
    purge_plugin_storage_rows(&mut conn, STUDIO_PREVIEW_PLUGIN_ID).map_err(teardown_error)?;
    // 同 purge_plugin_storage_rows：开头就拿写锁，争用时走 busy_timeout 等待。
    crate::storage::db::busy::with_immediate(&conn, |transaction| {
        for table in EXTRA_PREVIEW_TABLES {
            transaction.execute(
                &format!("DELETE FROM {table} WHERE plugin_id=?1"),
                [STUDIO_PREVIEW_PLUGIN_ID],
            )?;
        }
        Ok(())
    })
    .map_err(teardown_error)
}

fn remove_preview_data_dir(data_root: &Path) -> Result<(), String> {
    let path =
        layout::plugin_data_dir(data_root, STUDIO_PREVIEW_PLUGIN_ID).map_err(teardown_error)?;
    if path.file_name() != Some(OsStr::new(STUDIO_PREVIEW_PLUGIN_ID)) {
        return Err(teardown_error("preview data path is not the reserved id"));
    }
    purge_plugin_data_dir(&path).map_err(teardown_error)
}

/// 只删预览缓存根之下的目录；不在其下（或带 `..`）的路径一律拒绝。
fn remove_epoch_root(user_root: &Path, epoch_root: &Path) -> Result<(), String> {
    let cache_root = preview_cache_root(user_root);
    let confined = epoch_root.starts_with(&cache_root)
        && epoch_root != cache_root
        && epoch_root
            .components()
            .all(|part| !matches!(part, Component::ParentDir | Component::CurDir));
    if !confined {
        return Err(teardown_error("preview epoch is outside the preview cache"));
    }
    match std::fs::remove_dir_all(epoch_root) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(teardown_error(error)),
    }
}

pub(super) fn teardown_error(error: impl std::fmt::Display) -> String {
    format!("{STUDIO_PREVIEW_FAILED}: {error}")
}
