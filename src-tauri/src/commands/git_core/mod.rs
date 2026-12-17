//! git 命令的业务体（方案 C 支10a）：图形版 `git_*` 命令与终端桥 `git.*` 共用一份。
//!
//! 调用方只负责算出允许 git 操作的根边界（图形版按调用窗口，终端桥按项目 uuid，规则同
//! [`crate::commands::git::workspace_roots`]），这里做「调 [`crate::git_ops`] / [`crate::git_status`] →
//! 映射错误 → 写操作结束后（含失败与冲突）广播 `git_repo_changed`」。
//!
//! 不碰 tauri：事件经 [`crate::host::emit`]、资源目录经 [`crate::host::context`] 的 paths 取，
//! 运行占用（`confirmed` 门控）取自 [`super::git_parallel_core::running_units`]。
//!
//! - [`read`]：状态、基线、启用版本管理、分支列表、身份读取；
//! - [`sync`]：切换分支、恢复暂存、fetch、pull；
//! - [`publish`]：提交、取消、推送、身份写入、AI 起草、推送地址与远端；
//! - [`merge`]：合并、中止合并、标记已解决、删除暂存、「让 Agent 处理」的背景。

mod merge;
mod publish;
mod read;
mod sync;

use std::path::PathBuf;

use crate::git_ops::activity::{Gate, RunningUnit};
use crate::ipc::constants::events;
use crate::ipc::payloads::GitRepoChangedPayload;

pub use merge::{assist_context, mark_resolved, merge, merge_abort, stash_drop};
pub use publish::{
    cancel, commit, identity_set, push, push_all, push_url_add, push_url_remove, remote_add,
    suggest,
};
pub use read::{branches, ensure_repo, file_baseline, identity_get, status};
pub use sync::{fetch, pull, stash_restore, switch_branch};

/// 日志 target（与原命令层一致）。
const LOG_TARGET: &str = "git_ops";

/// 写操作结束后（含失败与冲突）广播到所有窗口与宿主内订阅方（终端桥），各端按仓库根刷新（§7.1）。
///
/// 经宿主上下文发（`EmitTarget::All`，图形版下就是 tauri `emit`）。
pub(crate) fn emit_repo_changed(root: &str, reason: &str) {
    // 各端收到事件就会刷新，先作废缓存，免得拿到写操作之前的状态。
    crate::git_status::status_cache::invalidate(std::path::Path::new(root));
    let payload = GitRepoChangedPayload {
        root: root.to_string(),
        reason: reason.to_string(),
    };
    if let Err(error) = crate::host::emit(events::GIT_REPO_CHANGED, payload) {
        tracing::warn!(target: LOG_TARGET, "广播 git_repo_changed 失败: {error}");
    }
}

/// 钩子 PATH 用的随包资源目录：经宿主上下文取（图形版下就是 tauri `path().resource_dir()`）。
fn resource_dir() -> Option<PathBuf> {
    crate::host::context()
        .ok()
        .and_then(|context| context.paths().resource_dir())
}

fn gate(units: &[RunningUnit], confirmed: bool) -> Gate<'_> {
    Gate { units, confirmed }
}

#[cfg(test)]
mod tests;
