//! 日志处理：清理控制字符 → 脱敏 → 取「错误附近 + 尾部」片段 → 解析指向本地文件的位置。

use std::collections::HashSet;
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;

use super::constants as c;
use super::types::{CicdFileRef, CicdJob, CicdRunState};
use crate::security::redaction::redact_sensitive;

const REDACTED: &str = "[REDACTED]";
const GAP_MARKER: &str = "\n…\n";
/// GitHub 在日志里标注错误的前缀，优先于一般关键字。
const GITHUB_ERROR_PREFIX: &str = "##[error]";
/// 解析文件路径时最多尝试剥掉的前导目录层数（runner 工作目录前缀）。
const MAX_STRIP_SEGMENTS: usize = 8;

static ANSI_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").expect("valid ansi regex"));
static GITLAB_SECTION_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"section_(?:start|end):\d+:[A-Za-z0-9_.\-\[\]]*").expect("valid section regex")
});
static GITHUB_TS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ").expect("valid ts regex")
});
static URL_CREDENTIAL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(https?://)[^\s/@:]+(?::[^\s/@]*)?@").expect("valid url credential regex")
});
static FILE_REF_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"((?:[A-Za-z]:)?[A-Za-z0-9_@./\\\-]+\.[A-Za-z0-9]{1,8})(?:[:(](\d{1,7}))(?:[:,](\d{1,5}))?")
        .expect("valid file ref regex")
});

/// 去掉 ANSI 颜色、GitLab 分段标记、GitHub 行首时间戳与回车。
pub fn clean(text: &str) -> String {
    let text = ANSI_RE.replace_all(text, "");
    let text = GITLAB_SECTION_RE.replace_all(&text, "");
    let text = GITHUB_TS_RE.replace_all(&text, "");
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// 脱敏：URL 内凭据 + 通用凭据形态（含平台令牌，见 `security::redaction`）。平台已遮蔽的 `***` 保持原样。
pub fn redact(text: &str) -> String {
    let text = URL_CREDENTIAL_RE.replace_all(text, format!("${{1}}{REDACTED}@"));
    redact_sensitive(text)
}

fn is_error_line(line: &str) -> bool {
    if line.contains(GITHUB_ERROR_PREFIX) {
        return true;
    }
    let lower = line.to_ascii_lowercase();
    c::LOG_ERROR_MARKERS.iter().any(|m| lower.contains(m))
}

fn take_lines_back(lines: &[&str], budget: usize) -> usize {
    let mut used = 0;
    let mut start = lines.len();
    while start > 0 {
        let cost = lines[start - 1].len() + 1;
        if used + cost > budget {
            break;
        }
        used += cost;
        start -= 1;
    }
    start
}

/// 片段：总长不超过 `max_bytes`；尾部占一半，另一半给尾部之前第一处错误附近的上下文。
/// 返回（片段，是否省略了内容）。
pub fn excerpt(text: &str, max_bytes: usize) -> (String, bool) {
    if text.len() <= max_bytes {
        return (text.to_string(), false);
    }
    let lines: Vec<&str> = text.lines().collect();
    let tail_start = take_lines_back(&lines, max_bytes / 2);
    let prefer_github = lines[..tail_start]
        .iter()
        .position(|l| l.contains(GITHUB_ERROR_PREFIX));
    let focus = prefer_github.or_else(|| lines[..tail_start].iter().position(|l| is_error_line(l)));
    let mut parts: Vec<String> = Vec::new();
    if let Some(at) = focus {
        let from = at.saturating_sub(c::LOG_CONTEXT_LINES);
        let to = (at + c::LOG_CONTEXT_LINES + 1).min(tail_start);
        let window = &lines[from..to];
        let keep = take_lines_back(window, max_bytes - max_bytes / 2);
        parts.push(window[keep..].join("\n"));
    }
    parts.push(lines[tail_start..].join("\n"));
    let joined = parts.join(GAP_MARKER);
    if joined.trim().is_empty() {
        return (byte_tail(text, max_bytes).to_string(), true);
    }
    (joined, true)
}

/// 按字节取尾部（落在字符边界上），用于整份日志只有一行超长内容的情况。
fn byte_tail(text: &str, max_bytes: usize) -> &str {
    let mut start = text.len().saturating_sub(max_bytes);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// 失败任务里第一个失败的步骤名（GitHub 有步骤；GitLab 没有）。
pub fn failed_step(job: &CicdJob) -> Option<String> {
    job.steps
        .iter()
        .find(|s| s.state == CicdRunState::Failed)
        .map(|s| s.name.clone())
}

/// 把日志里的 `path:line[:col]` 对齐到本地仓库：逐级剥掉 runner 的工作目录前缀，
/// 直到命中仓库内真实存在的文件；拒绝 `..`。
pub fn file_refs(text: &str, repo_root: &Path) -> Vec<CicdFileRef> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for caps in FILE_REF_RE.captures_iter(text) {
        if out.len() >= c::LOG_FILE_REFS_MAX {
            break;
        }
        let raw = caps.get(1).map(|m| m.as_str()).unwrap_or_default();
        let Some(line) = caps.get(2).and_then(|m| m.as_str().parse::<u32>().ok()) else {
            continue;
        };
        let column = caps.get(3).and_then(|m| m.as_str().parse::<u32>().ok());
        let Some(path) = resolve_local(raw, repo_root) else {
            continue;
        };
        if seen.insert((path.clone(), line)) {
            out.push(CicdFileRef { path, line, column });
        }
    }
    out
}

fn resolve_local(raw: &str, repo_root: &Path) -> Option<String> {
    let normalized = raw.replace('\\', "/");
    let segments: Vec<&str> = normalized
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    if segments.is_empty() || segments.contains(&"..") {
        return None;
    }
    let max_strip = MAX_STRIP_SEGMENTS.min(segments.len() - 1);
    (0..=max_strip).find_map(|skip| {
        let rel = segments[skip..].join("/");
        if rel.contains(':') {
            return None;
        }
        repo_root.join(&rel).is_file().then_some(rel)
    })
}

#[cfg(test)]
#[path = "logs_tests.rs"]
mod tests;
