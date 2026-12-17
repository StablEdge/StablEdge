//! 「查看差异」：分支相对起点的补丁文本（卡片上展开看，主 Agent 审阅用 `git diff base...branch`）。

use std::path::Path;

use serde::Serialize;
use specta::Type;

use super::super::{ops, WorktreeError, ERROR_GIT_FAILED};
use super::branches;

/// 补丁超过这个大小只返回开头，避免把大改动整份送进前端。
const PATCH_MAX_BYTES: usize = 512 * 1024;

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BranchDiff {
    pub name: String,
    pub branch: String,
    pub base_commit: String,
    pub patch: String,
    pub truncated: bool,
}

pub async fn branch_diff(
    user_root: &Path,
    thread_id: &str,
    name: &str,
) -> Result<BranchDiff, WorktreeError> {
    let row = branches::find(user_root, thread_id, name.trim())?;
    let range = format!("{}...{}", row.base_commit, row.branch);
    let out = ops::run_raw(
        &["diff", "--no-color", "--no-ext-diff", &range],
        Path::new(&row.repo_root),
    )
    .await?;
    if out.exit_code != Some(0) {
        return Err(WorktreeError::new(
            ERROR_GIT_FAILED,
            crate::git_status::exec::stderr_preview(&out.stderr),
        ));
    }
    let truncated = out.stdout.len() > PATCH_MAX_BYTES;
    let bytes = &out.stdout[..out.stdout.len().min(PATCH_MAX_BYTES)];
    Ok(BranchDiff {
        name: row.name,
        branch: row.branch,
        base_commit: row.base_commit,
        patch: String::from_utf8_lossy(bytes).into_owned(),
        truncated,
    })
}
