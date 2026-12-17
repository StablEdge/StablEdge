//! 子代理调研报告的落盘规则（`docs/mode/子代理状态与组合方案.md` §2.1）。
//!
//! 报告放在父对话目录下：`{conversations_dir}/{thread_id}/subagent-reports/{worker_id}.md`。
//! - 只有 `/secure/subagent-report/write` 能写、`/secure/subagent-report/delete` 能删，路径由宿主按
//!   `thread_id` + `worker_id` 计算，不接受调用方传路径；
//! - 文件网关对这个目录只读，且只放行本对话（见 `fs_guard::decision`）。
//!
//! 段名、扩展名与校验规则只在这里出现一处，写入路由与网关判定共用。

use crate::security::error::SecurityError;
use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};

/// 父对话目录下存放报告的子目录名。
pub const SUBAGENT_REPORTS_DIR: &str = "subagent-reports";
/// 报告文件扩展名。
pub const REPORT_EXTENSION: &str = "md";
/// 单份报告的字节上限：超过就拒绝追加，免得一份报告把对话目录撑爆。
pub const MAX_REPORT_BYTES: usize = 1024 * 1024;
/// `thread_id` / `worker_id` 的长度上限。
pub const MAX_REPORT_ID_CHARS: usize = 128;

pub const MODE_APPEND: &str = "append";
pub const MODE_REPLACE: &str = "replace";

pub const ERROR_INVALID_ID: &str = "SUBAGENT_REPORT_INVALID_ID";
pub const ERROR_INVALID_MODE: &str = "SUBAGENT_REPORT_INVALID_MODE";
pub const ERROR_TOO_LARGE: &str = "SUBAGENT_REPORT_TOO_LARGE";
pub const ERROR_READ_ONLY: &str = "SUBAGENT_REPORT_READ_ONLY";
pub const ERROR_OTHER_THREAD: &str = "SUBAGENT_REPORT_OTHER_THREAD";

#[derive(Debug, Deserialize)]
pub struct ReportWriteRequest {
    pub thread_id: String,
    pub worker_id: String,
    pub content: String,
    #[serde(default = "default_mode")]
    pub mode: String,
}

fn default_mode() -> String {
    MODE_APPEND.to_string()
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct ReportWriteResult {
    /// 报告的绝对路径，主 Agent 用它按目录分段读取。
    pub path: String,
    /// 写入后的总字节数。
    pub bytes: usize,
}

#[derive(Debug, Deserialize)]
pub struct ReportDeleteRequest {
    pub thread_id: String,
    pub worker_id: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct ReportDeleteResult {
    /// 删前文件是否存在；本来就没有时为 `false`，不算错误。
    pub deleted: bool,
}

/// 校验作为单个路径段使用的 ID：只允许字母、数字、`-`、`_`、`.`，且不能以 `.` 开头。
pub fn validate_id(label: &str, value: &str) -> Result<(), SecurityError> {
    let valid = !value.is_empty()
        && value.chars().count() <= MAX_REPORT_ID_CHARS
        && !value.starts_with('.')
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if valid {
        Ok(())
    } else {
        Err(SecurityError::Validation(format!(
            "{ERROR_INVALID_ID}: {label} 只能包含字母、数字、-、_、.，且不超过 {MAX_REPORT_ID_CHARS} 个字符"
        )))
    }
}

/// 某个对话的报告目录。
pub fn reports_dir(conversations_dir: &Path, thread_id: &str) -> PathBuf {
    conversations_dir.join(thread_id).join(SUBAGENT_REPORTS_DIR)
}

/// 别的对话读报告被拒时的文案：带上所属对话，并指明另存到工作区这条路
/// （`subagent_tool action=save_report` 或报告卡片「存入项目」，见 `security::subagent_report_save`）。
pub fn other_thread_message(owner_thread_id: &str) -> String {
    format!(
        "{ERROR_OTHER_THREAD}: 这份子代理报告属于对话 {owner_thread_id}，当前对话不能直接读。\
         请报告所属对话把报告另存到工作区（在那个对话里用 subagent_tool action=save_report，\
         或在报告卡片上点「存入项目」，会存到项目的 docs/subagent-reports/），再按普通项目文件读取；\
         可以用 conversation send 请对方另存"
    )
}

/// 某个子代理 run 的报告路径；ID 不合法时拒绝。
pub fn report_path(
    conversations_dir: &Path,
    thread_id: &str,
    worker_id: &str,
) -> Result<PathBuf, SecurityError> {
    validate_id("thread_id", thread_id)?;
    validate_id("worker_id", worker_id)?;
    Ok(reports_dir(conversations_dir, thread_id).join(format!("{worker_id}.{REPORT_EXTENSION}")))
}

/// `resolved` 落在某个对话的报告目录里时，返回该对话的 `thread_id`。
///
/// 两个参数都应是规范化后的绝对路径；`conversations_dir` 由调用方先 canonicalize。
/// 运行时只走相对路径版（fs_guard 已先剥掉前缀），这个绝对路径版只留给测试。
#[cfg(test)]
pub fn report_owner_thread(conversations_dir: &Path, resolved: &Path) -> Option<String> {
    report_owner_from_relative(resolved.strip_prefix(conversations_dir).ok()?)
}

/// 同 `report_owner_thread`，入参是相对 `conversations_dir` 的路径。
pub fn report_owner_from_relative(rest: &Path) -> Option<String> {
    let mut parts = rest.components().filter_map(|part| match part {
        Component::Normal(name) => Some(name.to_string_lossy().to_string()),
        _ => None,
    });
    let thread_id = parts.next()?;
    let segment = parts.next()?;
    segment
        .eq_ignore_ascii_case(SUBAGENT_REPORTS_DIR)
        .then_some(thread_id)
}

/// 按 `mode` 追加或覆盖报告，返回路径与写入后的总字节数。
pub fn write_report(
    conversations_dir: &Path,
    request: &ReportWriteRequest,
) -> Result<ReportWriteResult, SecurityError> {
    let path = report_path(conversations_dir, &request.thread_id, &request.worker_id)?;
    let append = match request.mode.as_str() {
        MODE_APPEND => true,
        MODE_REPLACE => false,
        other => {
            return Err(SecurityError::Validation(format!(
                "{ERROR_INVALID_MODE}: mode 只能是 {MODE_APPEND} 或 {MODE_REPLACE}，收到 {other}"
            )))
        }
    };
    // 只有「还没有报告」能当作 0 字节；其他读失败照实报错，免得追加退化成覆盖。
    let existing = match std::fs::metadata(&path) {
        Ok(meta) if append => meta.len() as usize,
        Ok(_) => 0,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
        Err(error) => return Err(error.into()),
    };
    let total = existing + request.content.len();
    if total > MAX_REPORT_BYTES {
        return Err(SecurityError::Validation(format!(
            "{ERROR_TOO_LARGE}: 报告写入后将达到 {total} 字节，超过上限 {MAX_REPORT_BYTES} 字节"
        )));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if append {
        use std::io::Write as _;
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?
            .write_all(request.content.as_bytes())?;
    } else {
        std::fs::write(&path, request.content.as_bytes())?;
    }
    Ok(ReportWriteResult {
        path: path.to_string_lossy().to_string(),
        bytes: total,
    })
}

/// 删掉一份报告：续跑的一轮失败、而上一轮本来就没有报告时，由 sidecar 回滚调用。
/// 文件不存在视为已删。
pub fn delete_report(
    conversations_dir: &Path,
    request: &ReportDeleteRequest,
) -> Result<ReportDeleteResult, SecurityError> {
    let path = report_path(conversations_dir, &request.thread_id, &request.worker_id)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(ReportDeleteResult { deleted: true }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(ReportDeleteResult { deleted: false })
        }
        Err(error) => Err(error.into()),
    }
}

/// 读报告时的调用方对话：隔离工作树里的子代理换成它的父对话，其余原样返回。
pub fn reader_thread(caller: &str) -> String {
    reader_thread_via(caller, |id| {
        crate::git_worktree::subagent_overlay(id).map(|overlay| overlay.parent_thread_id.clone())
    })
}

fn reader_thread_via(caller: &str, parent_of: impl Fn(&str) -> Option<String>) -> String {
    parent_of(caller).unwrap_or_else(|| caller.to_string())
}

#[cfg(test)]
#[path = "subagent_report_tests.rs"]
mod tests;
