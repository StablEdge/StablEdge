//! 导出文件放哪、叫什么、怎么写（规则同生图产物的落点）。
//!
//! 1. 落点：对话工作目录下的 `transcripts/`。项目对话在项目根下，全局对话在全局项目目录下，
//!    会话工作树里的对话在工作树的项目目录下；
//! 2. 兜底：SSH 对话、全局目录没配置、对话绑定未知、写入裁决不放行、或裁决出的路径不在工作
//!    目录里，一律退回 `<conversations_dir>/<thread_id>/out/`，保证已经识别的结果不丢；
//! 3. 文件名：`<源文件名去扩展名>[_<起>-<止>].<ext>`，重名依次加 `-2`、`-3`……，**不覆盖**
//!    （用 create_new 打开，并发时也不会覆盖）；
//! 4. 返回的一律是绝对路径，去掉 `\\?\` 前缀。

use std::path::{Path, PathBuf};

use tokio::io::AsyncWriteExt;

use super::codes;
use super::constants::{
    AUTO_SAVE_COUNTER_SEPARATOR, AUTO_SAVE_MAX_ATTEMPTS, CONVERSATION_OUT_DIR, TRANSCRIPTS_DIR,
    TRIM_RANGE_SEPARATOR, TRIM_TAG_SEPARATOR,
};
use super::error::JobError;
use super::options::Trim;
use crate::security::fs_guard::FileSecurityGuard;
use crate::security::thread_scope::ThreadScope;

const VERBATIM_PREFIX: &str = r"\\?\";
const VERBATIM_UNC_PREFIX: &str = r"\\?\UNC\";
const UNC_PREFIX: &str = r"\\";
/// 源文件名取不出主干时用的名字。
const FALLBACK_STEM: &str = "transcript";
/// 文件名里裁剪时间的小数位：整秒不带小数，否则一位。
const TRIM_TAG_DECIMALS: usize = 1;

/// 去掉 Windows 的 `\\?\` 前缀（`\\?\UNC\` 还原成 `\\`）。
pub(crate) fn strip_verbatim(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(VERBATIM_UNC_PREFIX) {
        return PathBuf::from(format!("{UNC_PREFIX}{rest}"));
    }
    match text.strip_prefix(VERBATIM_PREFIX) {
        Some(rest) => PathBuf::from(rest),
        None => path.to_path_buf(),
    }
}

/// 比较用的规范形式：去前缀，Windows 上不分大小写。
fn comparable(path: &Path) -> PathBuf {
    let plain = strip_verbatim(path);
    if cfg!(windows) {
        PathBuf::from(plain.to_string_lossy().to_lowercase())
    } else {
        plain
    }
}

/// 裁决回的路径可能是真实路径（展开了短文件名、联接），根按字面和真实路径各比一次。
fn is_within(path: &Path, root: &Path) -> bool {
    let path = comparable(path);
    path.starts_with(comparable(root))
        || std::fs::canonicalize(root).is_ok_and(|real| path.starts_with(comparable(&real)))
}

/// 对话的本机工作目录；SSH 对话、全局目录没配置、绑定未知时没有。
fn workspace_root(
    guard: &FileSecurityGuard,
    scope: &ThreadScope,
    thread_id: &str,
) -> Option<PathBuf> {
    if let Some(overlay) = crate::git_worktree::session(thread_id) {
        return Some(overlay.project_root.clone());
    }
    match scope {
        ThreadScope::Local { root } => Some(root.clone()),
        ThreadScope::Composite { .. } => scope.default_local_root().map(Path::to_path_buf),
        ThreadScope::Global if guard.projects_home_configured() => {
            Some(guard.projects_home().to_path_buf())
        }
        ThreadScope::Global | ThreadScope::Remote { .. } | ThreadScope::Unknown => None,
    }
}

/// thread id 只在兜底目录里当一级目录名用：不能带路径分隔符或 `..`。
fn safe_thread_dir(thread_id: &str) -> Option<&str> {
    let ok = !thread_id.is_empty()
        && thread_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then_some(thread_id)
}

/// 导出目录：工作目录下的 `transcripts/`，不可用时退回对话私有的 `out/`；
/// thread id 不合法时没有落点（调用方按写入失败处理，全文仍直接回给 Agent）。
pub(crate) fn export_dir(
    guard: &FileSecurityGuard,
    scope: &ThreadScope,
    thread_id: &str,
    conversations_dir: &Path,
) -> Option<PathBuf> {
    let in_workspace = workspace_root(guard, scope, thread_id).and_then(|root| {
        let dir = root.join(TRANSCRIPTS_DIR);
        let resolved = guard
            .validate_write_target(&dir.to_string_lossy(), Some(thread_id))
            .ok()?;
        (resolved.is_absolute() && is_within(&resolved, &root)).then(|| strip_verbatim(&resolved))
    });
    in_workspace.or_else(|| {
        let thread = safe_thread_dir(thread_id)?;
        Some(strip_verbatim(
            &conversations_dir.join(thread).join(CONVERSATION_OUT_DIR),
        ))
    })
}

/// 按对话当前绑定取导出目录（网关入口用）。
pub(crate) fn export_dir_for_thread(
    guard: &FileSecurityGuard,
    thread_id: &str,
    conversations_dir: &Path,
) -> Option<PathBuf> {
    let scope = guard.thread_scope_resolver().resolve(thread_id);
    export_dir(guard, &scope, thread_id, conversations_dir)
}

fn trim_tag(secs: f64) -> String {
    if secs.fract().abs() < f64::EPSILON {
        format!("{secs:.0}")
    } else {
        format!("{:.*}", TRIM_TAG_DECIMALS, secs)
    }
}

/// 文件名主干：`<源文件名去扩展名>[_<起>-<止>]`。
pub(crate) fn file_stem(source: &Path, trim: Option<Trim>) -> String {
    let stem = source
        .file_stem()
        .map(|stem| stem.to_string_lossy().trim().to_string())
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| FALLBACK_STEM.to_string());
    match trim {
        Some(trim) => format!(
            "{stem}{TRIM_TAG_SEPARATOR}{}{TRIM_RANGE_SEPARATOR}{}",
            trim_tag(trim.start),
            trim_tag(trim.end)
        ),
        None => stem,
    }
}

fn candidate(dir: &Path, stem: &str, extension: &str, attempt: usize) -> PathBuf {
    let counter = if attempt <= 1 {
        String::new()
    } else {
        format!("{AUTO_SAVE_COUNTER_SEPARATOR}{attempt}")
    };
    dir.join(format!("{stem}{counter}.{extension}"))
}

fn write_failed(error: &std::io::Error) -> JobError {
    tracing::warn!(kind = ?error.kind(), "media transcribe export write failed");
    JobError::new(
        codes::MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED,
        "识别结果没能写进文件，全文已直接返回",
    )
}

/// 在 `dir` 里写一个新文件（父目录不存在先建），重名换序号，绝不覆盖；返回去掉前缀的绝对路径。
pub(crate) async fn write_new(
    dir: &Path,
    stem: &str,
    extension: &str,
    content: &str,
) -> Result<PathBuf, JobError> {
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|error| write_failed(&error))?;
    for attempt in 1..=AUTO_SAVE_MAX_ATTEMPTS {
        let path = candidate(dir, stem, extension, attempt);
        let opened = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .await;
        let mut file = match opened {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(write_failed(&error)),
        };
        file.write_all(content.as_bytes())
            .await
            .map_err(|error| write_failed(&error))?;
        file.flush().await.map_err(|error| write_failed(&error))?;
        return Ok(strip_verbatim(&path));
    }
    Err(JobError::new(
        codes::MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED,
        "同名文件太多，没能保存识别结果，全文已直接返回",
    ))
}

/// 把全文写到用户指定的 `save_to`（覆盖已有文件；父目录不存在先建）。
pub(crate) async fn write_text(path: &Path, text: &str) -> Result<(), JobError> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| write_failed(&error))?;
    }
    tokio::fs::write(path, text)
        .await
        .map_err(|error| write_failed(&error))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stems_carry_the_trim_range() {
        let source = Path::new("录音/会议.final.mp4");
        assert_eq!(file_stem(source, None), "会议.final");
        let trim = Trim {
            start: 60.0,
            end: 90.5,
        };
        assert_eq!(file_stem(source, Some(trim)), "会议.final_60-90.5");
        assert_eq!(file_stem(Path::new(""), None), FALLBACK_STEM);
    }

    #[test]
    fn verbatim_prefixes_are_stripped() {
        assert_eq!(
            strip_verbatim(Path::new(r"\\?\D:\proj\transcripts")),
            PathBuf::from(r"D:\proj\transcripts")
        );
        assert_eq!(
            strip_verbatim(Path::new(r"\\?\UNC\srv\share\a")),
            PathBuf::from(r"\\srv\share\a")
        );
        assert_eq!(safe_thread_dir("thread-1_a"), Some("thread-1_a"));
        assert_eq!(safe_thread_dir("../x"), None);
        assert_eq!(safe_thread_dir(""), None);
    }

    #[tokio::test]
    async fn write_new_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("transcripts");
        let first = write_new(&target, "会议", "srt", "一").await.unwrap();
        let second = write_new(&target, "会议", "srt", "二").await.unwrap();
        assert_eq!(first, target.join("会议.srt"));
        assert_eq!(second, target.join("会议-2.srt"));
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "一");
        assert_eq!(std::fs::read_to_string(&second).unwrap(), "二");
    }

    #[tokio::test]
    async fn write_text_overwrites_the_chosen_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("out.md");
        write_text(&path, "旧").await.unwrap();
        write_text(&path, "新").await.unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "新");
        let folder = write_text(dir.path(), "x").await.unwrap_err();
        assert_eq!(folder.code, codes::MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED);
    }
}
