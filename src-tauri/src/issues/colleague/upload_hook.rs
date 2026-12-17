//! 本机改了派任务的本地状态（「开始做」「撤回开始」，Q272③a）后通知「需要上传」的钩子。
//!
//! 生效的实现是 [`TodoUploadHook`]：交给 `sync_shared::todo::upload_now`。团队版就是 Q242 的立即单独上传，
//! 在同一连接（事务）里排一条到期即发的出站项并唤醒后台同步，UB 待办未启用（未登录）时什么都不做；
//! Me 档没有上云，恒为什么都不做。
//! 上传状态由 `stabledge_upload::upload_status` 按 `started_at` 算（in_progress ↔ accepted）。
//!
//! 约定：`mark_now` 在本机写库的同一事务里被调用，只能做本机标记（写库或入队），不得做网络调用或阻塞；
//! 失败不影响本机动作本身：只记 warn，出站项缺失时由下一次本机变更或批量同步补上。

use rusqlite::Connection;

/// 本机状态变了、需要上传时的回调。
pub trait ColleagueUploadHook: Send + Sync {
    /// 这条任务的本地状态刚改过，标记为需要上传。默认什么都不做。
    fn mark_now(&self, _conn: &Connection, _issue_id: &str) {}
}

/// 接到 UB 待办上云（Q242）的立即单独上传。
pub struct TodoUploadHook;

impl ColleagueUploadHook for TodoUploadHook {
    fn mark_now(&self, conn: &Connection, issue_id: &str) {
        let now = crate::issues::store::now_ms();
        if let Err(error) = crate::issues::sync_shared::todo::upload_now(conn, issue_id, now) {
            tracing::warn!(
                issue_id,
                code = error.code,
                "colleague start upload enqueue failed"
            );
        }
    }
}

static TODO_UPLOAD: TodoUploadHook = TodoUploadHook;

/// 当前生效的钩子。
pub fn current() -> &'static dyn ColleagueUploadHook {
    &TODO_UPLOAD
}
