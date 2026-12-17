//! `sandbox_branches_changed`：某个对话的子代理分支变了（建、删、合并、应用、子代理归还时提交），
//! 广播给所有窗口，分支卡片据此重拉 `subagent_branch_list`。详见 `docs/events.md` §2.25。
//!
//! 宿主网关线程没有 `State<AppState>`，借 [`crate::host::context()`] 取宿主上下文；
//! 未注册（单测、启动早期）时静默跳过——事件只是刷新提示，列表本身随时可重拉。

use serde::Serialize;

use crate::ipc::constants::events::SANDBOX_BRANCHES_CHANGED;

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct SandboxBranchesChangedPayload {
    pub thread_id: String,
}

/// 通知前端 `thread_id` 的分支列表需要刷新。best-effort，失败只记日志。
pub fn branches_changed(thread_id: &str) {
    // 合并 / 应用会写回用户仓库，而这里只知道 thread：整体作废 git 状态缓存。
    crate::git_status::status_cache::invalidate_all();
    let Ok(app) = crate::host::context() else {
        return;
    };
    let payload = SandboxBranchesChangedPayload {
        thread_id: thread_id.to_string(),
    };
    if let Err(error) = app.emit(SANDBOX_BRANCHES_CHANGED, payload) {
        tracing::warn!(%error, thread_id, "emit sandbox_branches_changed failed");
    }
}

/// 结果成功时通知，原样返回结果；入口函数用它包一层，失败路径不发事件。
pub fn on_ok<T, E>(thread_id: &str, result: Result<T, E>) -> Result<T, E> {
    if result.is_ok() {
        branches_changed(thread_id);
    }
    result
}
