//! 子代理报告「存入项目」：把本对话的一份研究子代理报告复制到对话项目根下的
//! `docs/subagent-reports/<标题>.md`（同名追加 `-2`、`-3`…）。
//!
//! 报告卡片的 Tauri 命令（`commands::subagent_report_save`）与 Agent 的
//! `POST /secure/subagent-report/save`（`subagent_tool action=save_report`）共用这里：
//! - 源文件只认本对话的报告目录（`security::subagent_report::reports_dir`），调用方传不进别的路径；
//! - 目标经文件网关 [`crate::security::fs_guard`] 写入，与 Agent 写文件同一套可写范围裁决；
//! - 写前记入改动缓存（`edit_cache`），在「本对话改动」里能看到、能撤销。
//!
//! 存下来的是普通项目文件，别的对话按普通文件读，不受 `SUBAGENT_REPORT_OTHER_THREAD` 限制。
//! 设计见《子代理状态与组合方案》5e「报告存入项目」。

use std::fmt;
use std::path::{Path, PathBuf};

use tokio::sync::RwLock;

use crate::mobile::file_name::is_windows_reserved;
use crate::security::fs_guard::FileSecurityGuard;
use crate::security::subagent_report::{
    reports_dir, validate_id, ERROR_INVALID_ID, REPORT_EXTENSION,
};
use crate::security::thread_scope::ThreadScope;

/// 项目根下存报告的目录（相对路径段）。
pub const PROJECT_REPORTS_DIR: [&str; 2] = ["docs", "subagent-reports"];
/// 对话没有绑定单个本地项目（全局、联调组、SSH）时无处可存。
pub const ERROR_NO_PROJECT: &str = "SUBAGENT_REPORT_NO_PROJECT";
/// 源文件不是本对话的子代理报告。
pub const ERROR_NOT_REPORT: &str = "SUBAGENT_REPORT_NOT_FOUND";
/// 同名文件太多，序号用尽。
pub const ERROR_NAME_EXHAUSTED: &str = "SUBAGENT_REPORT_NAME_EXHAUSTED";
/// 读源报告或写目标失败（含文件网关拒绝，消息里带网关原因）。
pub const ERROR_SAVE_FAILED: &str = "SUBAGENT_REPORT_SAVE_FAILED";
/// 文件名主体的字符上限（不含序号与扩展名）。
const MAX_STEM_CHARS: usize = 80;
/// 同名时最多尝试到的序号。
const MAX_NAME_SUFFIX: u32 = 99;
const FALLBACK_STEM: &str = "report";
const REPLACEMENT: char = '-';
/// 主体是 Windows 保留设备名（`CON`、`nul.txt`…）时加的前缀，否则 `CON.md` 在 Windows 上写不进去。
const RESERVED_STEM_PREFIX: char = '_';
/// 调用方没给标题时，取报告里第一个一级标题。
const HEADING_PREFIX: &str = "# ";
const BOM: char = '\u{feff}';
const OP: &str = "subagent_report_save_to_project";

/// 存入失败：`code` 是稳定错误码，`message` 带操作名与原因。
#[derive(Debug)]
pub struct SaveError {
    pub code: &'static str,
    pub message: String,
}

impl SaveError {
    fn new(op: &str, code: &'static str, detail: impl fmt::Display) -> Self {
        Self {
            code,
            message: format!("{op}: {detail}"),
        }
    }
}

impl fmt::Display for SaveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

/// 存入结果：绝对路径与相对项目根的路径（`/` 分隔，给别的对话按项目文件读）。
#[derive(Debug)]
pub struct SavedCopy {
    pub path: PathBuf,
    pub relative_path: String,
}

/// 标题 → 文件名主体：去掉 Windows 不允许的字符与控制字符，裁掉首尾空白和点，限长；空时用 `report`；
/// 命中 Windows 保留设备名（不分大小写，带扩展名也算）时前面加 `_`。
pub fn report_file_stem(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                REPLACEMENT
            } else {
                c
            }
        })
        .take(MAX_STEM_CHARS)
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        FALLBACK_STEM.to_string()
    } else if is_windows_reserved(trimmed) {
        format!("{RESERVED_STEM_PREFIX}{trimmed}")
    } else {
        trimmed.to_string()
    }
}

/// 在 `dir` 里给 `stem` 找一个还没被占用的 `.md` 文件名。
pub fn free_report_path(dir: &Path, stem: &str) -> Option<PathBuf> {
    let first = dir.join(format!("{stem}.{REPORT_EXTENSION}"));
    if !first.exists() {
        return Some(first);
    }
    (2..=MAX_NAME_SUFFIX)
        .map(|n| dir.join(format!("{stem}-{n}.{REPORT_EXTENSION}")))
        .find(|candidate| !candidate.exists())
}

/// 报告正文里第一个一级标题（`# xxx`）。
fn heading_title(content: &[u8]) -> Option<String> {
    String::from_utf8_lossy(content)
        .lines()
        .find_map(|line| line.trim_start_matches(BOM).strip_prefix(HEADING_PREFIX))
        .map(|title| title.trim().to_string())
        .filter(|title| !title.is_empty())
}

/// 源报告必须落在本对话的报告目录里。
fn checked_source(
    conversations_dir: &Path,
    thread_id: &str,
    worker_id: &str,
) -> Result<PathBuf, SaveError> {
    const SOURCE_OP: &str = "subagent_report_save_to_project.source";
    validate_id("thread_id", thread_id)
        .and_then(|()| validate_id("worker_id", worker_id))
        .map_err(|e| SaveError::new(SOURCE_OP, ERROR_INVALID_ID, e))?;
    let path =
        reports_dir(conversations_dir, thread_id).join(format!("{worker_id}.{REPORT_EXTENSION}"));
    if !path.is_file() {
        return Err(SaveError::new(
            SOURCE_OP,
            ERROR_NOT_REPORT,
            "本对话没有这份报告（worker_id 不对，或报告已被删除）",
        ));
    }
    Ok(path)
}

async fn project_root(
    fs_guard: &RwLock<FileSecurityGuard>,
    thread_id: &str,
) -> Result<PathBuf, SaveError> {
    if let Some(session) = crate::git_worktree::session(thread_id) {
        return Ok(session.project_root.clone());
    }
    let resolver = fs_guard.read().await.thread_scope_resolver();
    match &*resolver.resolve_async(thread_id).await {
        ThreadScope::Local { root } => Ok(root.clone()),
        _ => Err(SaveError::new(
            "subagent_report_save_to_project.project",
            ERROR_NO_PROJECT,
            "只有绑定单个本地项目的对话能把报告存入项目",
        )),
    }
}

/// 把本对话 `worker_id` 的报告存到项目根下 `docs/subagent-reports/<标题>.md`。
///
/// `title` 为空时取报告里第一个一级标题，再没有就用 `worker_id`。
pub async fn save_to_project(
    fs_guard: &RwLock<FileSecurityGuard>,
    conversations_dir: &Path,
    user_root: &Path,
    thread_id: &str,
    worker_id: &str,
    title: Option<&str>,
) -> Result<SavedCopy, SaveError> {
    let source = checked_source(conversations_dir, thread_id, worker_id)?;
    let content = tokio::fs::read(&source)
        .await
        .map_err(|e| SaveError::new(OP, ERROR_SAVE_FAILED, format!("read: {e}")))?;
    let root = project_root(fs_guard, thread_id).await?;
    let dir = PROJECT_REPORTS_DIR
        .iter()
        .fold(root, |acc, part| acc.join(part));
    let title = match title.map(str::trim) {
        Some(given) if !given.is_empty() => given.to_string(),
        _ => heading_title(&content).unwrap_or_else(|| worker_id.to_string()),
    };
    let target = free_report_path(&dir, &report_file_stem(&title))
        .ok_or_else(|| SaveError::new(OP, ERROR_NAME_EXHAUSTED, "同名报告太多，请先整理目录"))?;
    let file_name = target
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    let target_str = target.to_string_lossy().to_string();
    let guard = fs_guard.read().await;
    let resolved = guard
        .validate_path_for_thread(&target_str, Some(thread_id))
        .map_err(|e| SaveError::new(OP, ERROR_SAVE_FAILED, format!("target: {e}")))?;
    if let Err(error) =
        crate::edit_cache::snapshot_before_write_async(user_root, thread_id, &resolved).await
    {
        tracing::warn!(%error, "subagent report save: edit cache snapshot failed");
    }
    let written = guard
        .write_file_bytes(&target_str, &content, Some(thread_id))
        .await
        .map_err(|e| SaveError::new(OP, ERROR_SAVE_FAILED, format!("write: {e}")))?;
    drop(guard);
    if let Err(error) = crate::edit_cache::record_write_churn_async(
        user_root,
        thread_id,
        &written,
        Vec::new(),
        content,
    )
    .await
    {
        tracing::warn!(%error, "subagent report save: churn record failed");
    }
    Ok(SavedCopy {
        path: written,
        relative_path: format!("{}/{file_name}", PROJECT_REPORTS_DIR.join("/")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stem_strips_illegal_characters_and_falls_back() {
        assert_eq!(report_file_stem("登录: 流程/调研?"), "登录- 流程-调研-");
        assert_eq!(report_file_stem("  ..  "), FALLBACK_STEM);
        assert_eq!(
            report_file_stem(&"长".repeat(200)).chars().count(),
            MAX_STEM_CHARS
        );
    }

    #[test]
    fn stem_prefixes_windows_reserved_device_names() {
        for (title, stem) in [
            ("CON", "_CON"),
            ("nul", "_nul"),
            (" Aux ", "_Aux"),
            ("prn.txt", "_prn.txt"),
            ("com1", "_com1"),
            ("LPT9.log", "_LPT9.log"),
        ] {
            assert_eq!(report_file_stem(title), stem, "{title}");
        }
        for title in ["COM10", "LPT0", "console", "调研 CON"] {
            assert_eq!(report_file_stem(title), title);
        }
    }

    #[test]
    fn free_path_appends_suffix_when_taken() {
        let dir = tempfile::tempdir().unwrap();
        let first = free_report_path(dir.path(), "a").unwrap();
        assert_eq!(first, dir.path().join("a.md"));
        std::fs::write(&first, "x").unwrap();
        let second = free_report_path(dir.path(), "a").unwrap();
        assert_eq!(second, dir.path().join("a-2.md"));
    }

    #[test]
    fn source_must_be_this_threads_report() {
        let dir = tempfile::tempdir().unwrap();
        let invalid = checked_source(dir.path(), "t1", "../w").unwrap_err();
        assert_eq!(invalid.code, ERROR_INVALID_ID);
        let missing = checked_source(dir.path(), "t1", "w1").unwrap_err();
        assert_eq!(missing.code, ERROR_NOT_REPORT);
        let reports = reports_dir(dir.path(), "t1");
        std::fs::create_dir_all(&reports).unwrap();
        std::fs::write(reports.join("w1.md"), "# r\n").unwrap();
        assert!(checked_source(dir.path(), "t1", "w1").is_ok());
        assert_eq!(
            checked_source(dir.path(), "t2", "w1").unwrap_err().code,
            ERROR_NOT_REPORT
        );
    }

    #[test]
    fn heading_title_takes_first_level_one_heading() {
        let report = "\u{feff}# 调研：登录流程\n\n## 结论\n# 第二个\n".as_bytes();
        assert_eq!(heading_title(report).as_deref(), Some("调研：登录流程"));
        assert_eq!(heading_title(b"## only level two\nbody\n"), None);
        assert_eq!(heading_title(b"#   \n"), None);
    }
}
