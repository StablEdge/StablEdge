//! 单个 `file://` 请求的裁决：放行、改由宿主回索引页、拒绝。
//!
//! 与 CDP 无关，便于用假判定器单测；`edge::file_guard` 只负责把裁决翻成 Fetch 命令。

use super::codes::INDEX_MAX_ENTRIES;
use super::index_page::{self, IndexEntry};
use super::{file_url_to_path, is_file_url, url_rejected_message, FileAccessJudge};
use crate::security::path_norm::strip_unc_prefix;
use std::path::Path;

/// 对一次 `file://` 请求的裁决。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileVerdict {
    /// 判定通过的普通文件：原样交给 Chromium 加载。
    Allow,
    /// 判定通过的目录：用宿主生成的过滤后索引页应答（HTML）。
    Index(String),
    /// 拒绝，附原因（日志用；页面只看到 `ERR_ACCESS_DENIED`）。
    Deny(String),
}

/// 裁决一个被暂停的请求 URL。任何一步出错都按拒绝处理。
pub async fn judge_url(judge: &dyn FileAccessJudge, thread_id: &str, url: &str) -> FileVerdict {
    // 拦截模式只匹配 file://，走到这里却不是 file 说明匹配口径变了，宁可拒绝。
    if !is_file_url(url) {
        return FileVerdict::Deny(url_rejected_message("not a file URL"));
    }
    let path = match file_url_to_path(url) {
        Ok(path) => path,
        Err(reason) => return FileVerdict::Deny(url_rejected_message(&reason)),
    };
    let resolved = match judge.check(thread_id, &path).await {
        Ok(resolved) => resolved,
        Err(reason) => return FileVerdict::Deny(reason),
    };
    let is_dir = tokio::fs::metadata(&resolved)
        .await
        .map(|meta| meta.is_dir())
        .unwrap_or(false);
    if !is_dir {
        return FileVerdict::Allow;
    }
    match build_index(judge, thread_id, &resolved).await {
        Ok(html) => FileVerdict::Index(html),
        Err(reason) => FileVerdict::Deny(reason),
    }
}

/// 读目录、逐项过判定，只保留通过的条目。读目录失败按拒绝处理。
pub async fn build_index(
    judge: &dyn FileAccessJudge,
    thread_id: &str,
    dir: &Path,
) -> Result<String, String> {
    let dir = strip_unc_prefix(dir).to_path_buf();
    let mut read_dir = tokio::fs::read_dir(&dir)
        .await
        .map_err(|e| format!("read directory failed: {e}"))?;
    let mut entries = Vec::new();
    let mut truncated = false;
    while let Some(entry) = read_dir
        .next_entry()
        .await
        .map_err(|e| format!("read directory failed: {e}"))?
    {
        if entries.len() >= INDEX_MAX_ENTRIES {
            truncated = true;
            break;
        }
        let path = entry.path();
        // 受保护的子项在这里就被判掉，不出现在页面上。
        let Ok(resolved) = judge.check(thread_id, &path).await else {
            continue;
        };
        let is_dir = tokio::fs::metadata(&resolved)
            .await
            .map(|meta| meta.is_dir())
            .unwrap_or(false);
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some(item) = IndexEntry::from_path(name, &path, is_dir) {
            entries.push(item);
        }
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    Ok(index_page::render(
        &dir.to_string_lossy(),
        &entries,
        truncated,
    ))
}
