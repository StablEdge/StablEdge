//! 过期产出清理的宿主主体（方案 C 支 9b：N15），图形版 `agent_output_cleanup` 和终端桥
//! `storage.cleanup.*` 共用。不在 `gui` 门控里。
//!
//! 先算清单（[`plan_blocking`]，只数不删），再按清单删（[`apply_blocking`]）。终端的预览就是清单本身；
//! 执行时宿主按当时的保留天数重新算一遍清单再删，不接受客户端传来的列表。
//!
//! 出错语义：
//! - 读不了 `conversations_dir` / 某个 `out/`：当作没有可清的，跳过（同首次安装、无对话）。
//! - 某个日期目录删不掉：跳过它、计进 `failed_dirs`，其余照删，不中断；已删的不可撤销。下次清理会再试，
//!   整体幂等。
//! - 删完后同步产物索引（`prune_missing`）失败才整体报错（`AGENT_OUTPUT_*`）。

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::agent_output::{AgentOutputError, AgentOutputService};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;

use super::types::CleanupResult;

/// 每个对话目录下放产出的子目录名。
const OUT_DIR: &str = "out";
/// 旧版产出清单文件，不是日期目录，不清。
const LEGACY_MANIFEST: &str = "manifest.json";
/// 日期目录名的格式（按字符串比较即按日期比较）。
const DATE_FORMAT: &str = "%Y-%m-%d";
/// 日志 target。
const LOG_TARGET: &str = "agent_output";

/// 清单里的一项：某个对话的一个过期日期目录。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub(crate) struct CleanupItem {
    pub thread_id: String,
    pub date: String,
    #[serde(skip)]
    pub path: PathBuf,
    /// 日期目录下直接的条目数（与改造前的计数口径一致）。
    pub files: u64,
    pub bytes: u64,
}

/// 过期产出清单（预览）。
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub(crate) struct CleanupPlan {
    pub retention_days: u32,
    /// 早于这一天（不含）的日期目录会被删。
    pub cutoff_date: String,
    pub dirs: u64,
    pub files: u64,
    pub bytes: u64,
    pub items: Vec<CleanupItem>,
}

/// `today - retention_days` 的日期串。
pub(crate) fn cutoff_date(today: chrono::NaiveDate, retention_days: u32) -> String {
    (today - chrono::Duration::days(i64::from(retention_days)))
        .format(DATE_FORMAT)
        .to_string()
}

fn is_dir(entry: &std::fs::DirEntry) -> bool {
    entry.metadata().map(|m| m.is_dir()).unwrap_or(false)
}

/// 目录递归字节数（不跟随符号链接；读不了的条目跳过）。
fn dir_bytes(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => dir_bytes(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

/// 只数不删：`conversations_dir/<thread>/out/<日期>` 里日期早于 `cutoff` 的目录。按对话、日期排序。
pub(crate) fn plan_blocking(
    conversations_dir: &Path,
    retention_days: u32,
    cutoff: &str,
) -> CleanupPlan {
    let mut plan = CleanupPlan {
        retention_days,
        cutoff_date: cutoff.to_owned(),
        ..CleanupPlan::default()
    };
    let Ok(threads) = std::fs::read_dir(conversations_dir) else {
        return plan;
    };
    for thread in threads.flatten().filter(is_dir) {
        let Ok(dates) = std::fs::read_dir(thread.path().join(OUT_DIR)) else {
            continue;
        };
        let thread_id = thread.file_name().to_string_lossy().into_owned();
        for date in dates.flatten().filter(is_dir) {
            let name = date.file_name().to_string_lossy().into_owned();
            if name == LEGACY_MANIFEST || name.as_str() >= cutoff {
                continue;
            }
            let path = date.path();
            let files = std::fs::read_dir(&path)
                .map(|rd| rd.count() as u64)
                .unwrap_or(0);
            let bytes = dir_bytes(&path);
            plan.dirs += 1;
            plan.files += files;
            plan.bytes += bytes;
            plan.items.push(CleanupItem {
                thread_id: thread_id.clone(),
                date: name,
                path,
                files,
                bytes,
            });
        }
    }
    plan.items
        .sort_by(|a, b| (&a.thread_id, &a.date).cmp(&(&b.thread_id, &b.date)));
    plan
}

/// 按清单删；单项失败跳过并计数（见模块文档）。
pub(crate) fn apply_blocking(plan: &CleanupPlan) -> CleanupResult {
    let mut result = CleanupResult {
        deleted_dirs: 0,
        deleted_files: 0,
        cutoff_date: plan.cutoff_date.clone(),
        failed_dirs: 0,
    };
    for item in &plan.items {
        match std::fs::remove_dir_all(&item.path) {
            Ok(()) => {
                result.deleted_dirs += 1;
                result.deleted_files += item.files;
            }
            Err(error) => {
                result.failed_dirs += 1;
                tracing::warn!(target: LOG_TARGET, path = ?item.path, %error, "output cleanup skipped a directory");
            }
        }
    }
    result
}

/// 产物服务的错误 → 命令错误（图形版 `agent_output_*` 命令共用）。
pub(crate) fn command_error(error: AgentOutputError) -> SerializableError {
    tracing::warn!(
        target: LOG_TARGET,
        code = error.code(),
        retryable = error.retryable(),
        "agent output command failed: {error}"
    );
    if error.retryable() {
        SerializableError::retryable(error.code(), error.to_string())
    } else {
        SerializableError::new(error.code(), error.to_string())
    }
}

/// 按当前保留天数算清单（只读）。
pub(crate) async fn preview(state: &AppState) -> CommandResult<CleanupPlan> {
    let retention_days = state.user_config.read().await.output_retention_days;
    let cutoff = cutoff_date(chrono::Local::now().date_naive(), retention_days);
    let dir = state.conversations_dir();
    tokio::task::spawn_blocking(move || plan_blocking(&dir, retention_days, &cutoff))
        .await
        .map_err(|e| super::types::agent_output_err("agent_output_cleanup", "join", e))
}

/// 重新算清单、删、同步产物索引。调用方负责作用域校验与写锁。
pub(crate) async fn run(state: &AppState) -> CommandResult<CleanupResult> {
    let plan = preview(state).await?;
    let result = tokio::task::spawn_blocking(move || apply_blocking(&plan))
        .await
        .map_err(|e| super::types::agent_output_err("agent_output_cleanup", "join", e))?;
    AgentOutputService::new(state.user_root(), state.conversations_dir())
        .prune_missing()
        .map_err(command_error)?;
    Ok(result)
}

#[cfg(test)]
#[path = "agent_output_core_tests.rs"]
mod tests;
