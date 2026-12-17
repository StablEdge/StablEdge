//! SFTP 兜底遍历：远端没有 rg 时的降级检索路径（`degraded: true`）。
//!
//! 纯 Rust BFS 遍历 + [`super::name_match::TextMatcher`] 做文件名/内容匹配；
//! 受目录数、文件数、单文件字节数三重上限保护，避免大仓库把宿主拖垮。
//! glob 语义在这里退化为"子串匹配"（不是完整 gitignore glob），这是
//! degraded 路径的已知妥协，在 `WorkspaceSearchResult::degraded` 字段中
//! 如实反映给前端。
//!
//! 只接受检索条件 [`WorkspaceSearchCriteria`]，返回累加器和结束状态：图形版引擎自己带上
//! `search_id` 拼响应，Security Gateway 只取按文件分组的命中。

use super::accumulate::{effective_limit, FileAccumulator};
use super::constants::{
    DEFAULT_EXCLUDES, MODE_FILES, SFTP_WALK_MAX_DIRS, SFTP_WALK_MAX_FILES,
    SFTP_WALK_MAX_FILE_BYTES, SFTP_WALK_TIMEOUT, STATUS_CANCELLED, STATUS_OK, STATUS_TRUNCATED,
};
use super::engine_local::build_files_match;
use super::json_parse::byte_offset_to_char_column;
use super::name_match::TextMatcher;
use super::types::{WorkspaceSearchCriteria, WorkspaceSearchMatch};
use crate::commands::error::SerializableError;
use crate::remote::sftp;
use russh_sftp::client::SftpSession;
use tokio::sync::watch;

fn is_excluded(name: &str, extra_excludes: &[String]) -> bool {
    DEFAULT_EXCLUDES.contains(&name) || extra_excludes.iter().any(|e| name.contains(e.as_str()))
}

fn passes_include(name: &str, includes: &[String]) -> bool {
    includes.is_empty() || includes.iter().any(|inc| name.contains(inc.as_str()))
}

async fn read_file_lines(sftp: &SftpSession, path: &str) -> Option<Vec<String>> {
    let meta = sftp::stat(sftp, path).await.ok()?;
    if meta.size > SFTP_WALK_MAX_FILE_BYTES {
        return None;
    }
    let bytes = sftp::read_bytes(sftp, path).await.ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Some(text.lines().map(str::to_string).collect())
}

fn content_matches(
    line: &str,
    matcher: &TextMatcher,
    path: &str,
    line_no: u32,
) -> Vec<WorkspaceSearchMatch> {
    matcher
        .find_all(line)
        .map(|(start, end)| WorkspaceSearchMatch {
            path: path.to_string(),
            line: line_no,
            column: byte_offset_to_char_column(line, start),
            end_column: byte_offset_to_char_column(line, end),
            preview: line
                .chars()
                .take(super::constants::PREVIEW_LINE_MAX_CHARS)
                .collect(),
            match_text: line[start..end].to_string(),
        })
        .collect()
}

/// SFTP 兜底遍历入口。`sftp` 必须来自已建立的远端会话。
///
/// 返回命中累加器和结束状态（`constants::STATUS_*`）。
pub async fn run(
    sftp: &SftpSession,
    root: &str,
    req: &WorkspaceSearchCriteria,
    mut cancel_rx: watch::Receiver<bool>,
) -> Result<(FileAccumulator, &'static str), SerializableError> {
    let matcher = TextMatcher::build(&req.query, req.case_sensitive, req.whole_word, req.regex)?;
    let limit = effective_limit(req.limit);
    let mut acc = FileAccumulator::new();

    let mut dirs_visited = 0usize;
    let mut files_visited = 0usize;
    let mut stack: Vec<String> = vec![root.to_string()];
    let mut status = STATUS_OK;

    let deadline = tokio::time::sleep(SFTP_WALK_TIMEOUT);
    tokio::pin!(deadline);

    'walk: while let Some(dir) = stack.pop() {
        if dirs_visited >= SFTP_WALK_MAX_DIRS {
            status = STATUS_TRUNCATED;
            break;
        }
        dirs_visited += 1;

        let entries = tokio::select! {
            biased;
            _ = cancel_rx.changed() => { status = STATUS_CANCELLED; break 'walk; }
            _ = &mut deadline => { status = STATUS_TRUNCATED; break 'walk; }
            res = sftp::list_dir(sftp, &dir) => match res {
                Ok(entries) => entries,
                Err(_) => continue,
            },
        };

        for entry in entries {
            if cancel_rx.has_changed().unwrap_or(false) {
                status = STATUS_CANCELLED;
                break 'walk;
            }
            if is_excluded(&entry.name, &req.exclude) {
                continue;
            }
            if entry.is_dir {
                stack.push(entry.path);
                continue;
            }
            if !passes_include(&entry.name, &req.include) {
                continue;
            }
            if files_visited >= SFTP_WALK_MAX_FILES {
                status = STATUS_TRUNCATED;
                break 'walk;
            }
            files_visited += 1;

            let hit = if req.mode == MODE_FILES {
                matcher
                    .is_match(&entry.name)
                    .then(|| vec![build_files_match(&entry.path, &matcher, &req.query)])
            } else {
                let lines = tokio::select! {
                    biased;
                    _ = cancel_rx.changed() => { status = STATUS_CANCELLED; break 'walk; }
                    lines = read_file_lines(sftp, &entry.path) => lines,
                };
                lines.map(|lines| {
                    lines
                        .into_iter()
                        .enumerate()
                        .flat_map(|(idx, line)| {
                            content_matches(&line, &matcher, &entry.path, idx as u32 + 1)
                        })
                        .collect::<Vec<_>>()
                })
            };

            if let Some(matches) = hit.filter(|m| !m.is_empty()) {
                if acc.push(&entry.path, matches, limit) {
                    status = STATUS_TRUNCATED;
                    break 'walk;
                }
            }
        }
    }

    Ok((acc, status))
}
