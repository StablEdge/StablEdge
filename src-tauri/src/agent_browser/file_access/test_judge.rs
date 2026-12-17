//! 单测用的判定器：只放行 `root` 之下、且不经过 [`PROTECTED_NAME`] 目录的路径。
//!
//! 模拟 fs_guard 的两条核心规则（工作区范围 + 受保护目录），先 canonicalize 再比对，
//! 与生产判定器一样折叠 `..`、大小写与联接。真实规则的用例在 `fs_guard/tests/browser.rs`。

use super::{FileAccessJudge, ERROR_FILE_URL_REJECTED};
use crate::agent_browser::backend::BoxFuture;
use std::path::{Path, PathBuf};

/// 模拟受保护目录的名字。
pub(crate) const PROTECTED_NAME: &str = ".stabledge";
/// 越界时的拒绝原因（与 fs_guard 的 Restricted 文案同一关键词）。
pub(crate) const OUTSIDE_REASON: &str = "outside allowed directories";
/// 命中受保护目录时的拒绝原因。
pub(crate) const PROTECTED_REASON: &str = "inside a protected private data directory";

#[derive(Debug, Clone)]
pub(crate) struct RootJudge {
    pub root: PathBuf,
}

impl RootJudge {
    pub(crate) fn new(root: &Path) -> Self {
        Self {
            root: std::fs::canonicalize(root).expect("canonicalize test root"),
        }
    }
}

impl FileAccessJudge for RootJudge {
    fn check<'a>(
        &'a self,
        _thread_id: &'a str,
        path: &'a Path,
    ) -> BoxFuture<'a, Result<PathBuf, String>> {
        Box::pin(async move {
            let canonical = std::fs::canonicalize(path)
                .map_err(|e| format!("{ERROR_FILE_URL_REJECTED}: test judge: {e}"))?;
            if !canonical.starts_with(&self.root) {
                return Err(OUTSIDE_REASON.to_string());
            }
            if canonical
                .components()
                .any(|part| part.as_os_str() == PROTECTED_NAME)
            {
                return Err(PROTECTED_REASON.to_string());
            }
            Ok(canonical)
        })
    }
}
