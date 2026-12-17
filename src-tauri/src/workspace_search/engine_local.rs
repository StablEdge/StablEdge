//! 本地工作区检索：`crate::runtime_bin::resolve_rg` 解析内置 rg，经
//! [`super::rg_process::stream_rg_lines`] 流式执行，实时聚合结构化命中。
//!
//! 本地 rg 检索只有图形版的工作区搜索命令用，只在 `gui` 下编；[`build_files_match`]
//! 还给 SFTP 兜底遍历（Security Gateway 远端检索）用，两种构建都编。

use super::name_match::TextMatcher;
use super::types::WorkspaceSearchMatch;
#[cfg(feature = "gui")]
use super::{
    accumulate::{effective_limit, FileAccumulator},
    codes,
    json_parse::parse_match_line,
    rg_args::{build_content_args, build_files_args},
    rg_process::{stream_rg_lines, LineAction, StreamOutcome},
    types::{WorkspaceSearchRequest, WorkspaceSearchResult},
};
#[cfg(feature = "gui")]
use crate::commands::error::SerializableError;
#[cfg(feature = "gui")]
use std::path::Path;
#[cfg(feature = "gui")]
use tokio::sync::watch;

#[cfg(feature = "gui")]
async fn run_content(
    rg_path: &Path,
    root: &Path,
    req: &WorkspaceSearchRequest,
    cancel_rx: watch::Receiver<bool>,
) -> Result<WorkspaceSearchResult, SerializableError> {
    let limit = effective_limit(req.limit);
    let args = build_content_args(req, &root.to_string_lossy());
    let mut acc = FileAccumulator::new();

    let outcome = stream_rg_lines(
        rg_path,
        root,
        args,
        cancel_rx,
        super::constants::SEARCH_TIMEOUT,
        |line| {
            let Some(parsed) = parse_match_line(line) else {
                return LineAction::Continue;
            };
            if acc.push(&parsed.path, parsed.matches, limit) {
                LineAction::StopTruncated
            } else {
                LineAction::Continue
            }
        },
    )
    .await
    .map_err(|e| {
        SerializableError::retryable(codes::WORKSPACE_SEARCH_EXEC_FAILED, e.to_string())
    })?;

    validate_clean_exit(&outcome, acc.match_count())?;
    Ok(acc.into_result(req.search_id.clone(), outcome.status, false))
}

/// 单个文件名命中转成一个"合成"匹配：line=0 表示"这是文件名命中而非内容命中"，
/// column/end_column 是文件名内命中片段的字符偏移（基名内定位不到时退化为
/// `1..1` + 原始 query 展示，仍保证前端有内容可高亮）。
pub(super) fn build_files_match(
    path: &str,
    matcher: &TextMatcher,
    fallback_text: &str,
) -> WorkspaceSearchMatch {
    let file_name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let (column, end_column, match_text) = matcher
        .find_all(file_name)
        .next()
        .map(|(s, e)| {
            (
                file_name[..s].chars().count() as u32 + 1,
                file_name[..e].chars().count() as u32 + 1,
                file_name[s..e].to_string(),
            )
        })
        .unwrap_or((1, 1, fallback_text.to_string()));
    WorkspaceSearchMatch {
        path: path.to_string(),
        line: 0,
        column,
        end_column,
        preview: file_name.to_string(),
        match_text,
    }
}

#[cfg(feature = "gui")]
async fn run_files(
    rg_path: &Path,
    root: &Path,
    req: &WorkspaceSearchRequest,
    cancel_rx: watch::Receiver<bool>,
) -> Result<WorkspaceSearchResult, SerializableError> {
    let limit = effective_limit(req.limit);
    let args = build_files_args(req, &root.to_string_lossy());
    let matcher = TextMatcher::build(&req.query, req.case_sensitive, req.whole_word, req.regex)?;
    let mut acc = FileAccumulator::new();

    let outcome = stream_rg_lines(
        rg_path,
        root,
        args,
        cancel_rx,
        super::constants::SEARCH_TIMEOUT,
        |line| {
            let path = line.trim();
            if path.is_empty() || !matcher.is_match(path) {
                return LineAction::Continue;
            }
            let m = build_files_match(path, &matcher, &req.query);
            if acc.push(path, vec![m], limit) {
                LineAction::StopTruncated
            } else {
                LineAction::Continue
            }
        },
    )
    .await
    .map_err(|e| {
        SerializableError::retryable(codes::WORKSPACE_SEARCH_EXEC_FAILED, e.to_string())
    })?;

    validate_clean_exit(&outcome, acc.match_count())?;
    Ok(acc.into_result(req.search_id.clone(), outcome.status, false))
}

/// rg 退出码 0 = 有命中，1 = 无命中（正常），其它码在完全没产出时视为错误。
#[cfg(feature = "gui")]
fn validate_clean_exit(outcome: &StreamOutcome, match_count: u32) -> Result<(), SerializableError> {
    if outcome.status != super::constants::STATUS_OK {
        return Ok(());
    }
    match outcome.exit_code {
        Some(0) | Some(1) | None => Ok(()),
        Some(_) if match_count > 0 => Ok(()),
        Some(code) => Err(SerializableError::new(
            codes::WORKSPACE_SEARCH_EXEC_FAILED,
            format!("ripgrep exited with {code}: {}", outcome.stderr.trim()),
        )),
    }
}

/// 本地检索入口：解析内置 rg → 按 mode 分流。
#[cfg(feature = "gui")]
pub async fn run(
    resource_dir: &Path,
    root: &Path,
    req: &WorkspaceSearchRequest,
    cancel_rx: watch::Receiver<bool>,
) -> Result<WorkspaceSearchResult, SerializableError> {
    let rg_path = crate::runtime_bin::resolve_rg(resource_dir).ok_or_else(|| {
        SerializableError::new(
            codes::WORKSPACE_SEARCH_RG_UNAVAILABLE,
            "bundled ripgrep is missing and rg is not on PATH",
        )
    })?;

    if req.mode == super::constants::MODE_FILES {
        run_files(&rg_path, root, req, cancel_rx).await
    } else {
        run_content(&rg_path, root, req, cancel_rx).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_match_uses_basename_span_when_found() {
        let matcher = TextMatcher::build("needle", false, false, false).unwrap();
        let m = build_files_match("src/needle_finder.rs", &matcher, "needle");
        assert_eq!(m.preview, "needle_finder.rs");
        assert_eq!(m.match_text, "needle");
        assert_eq!(m.column, 1);
    }

    #[test]
    fn files_match_falls_back_when_query_only_in_directory_part() {
        let matcher = TextMatcher::build("srcdir", false, false, false).unwrap();
        let m = build_files_match("srcdir/lib.rs", &matcher, "srcdir");
        assert_eq!(m.match_text, "srcdir");
        assert_eq!(m.column, 1);
        assert_eq!(m.end_column, 1);
    }
}
