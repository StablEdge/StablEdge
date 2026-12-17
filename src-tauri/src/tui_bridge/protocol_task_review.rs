//! 任务人工审核的桥协议常量：方法名、推送事件名、`hello.host.capabilities` 里追加的能力串、字段名。
//! 实现在 `task_review.rs`，待审表在 `crate::task_engine::review`。
//!
//! 只有宿主任务引擎跑的运行（终端发起的手动运行等）会经这里审核；图形版窗口里跑的任务在窗口里审核。

/// 方法名。
pub mod methods {
    /// 本宿主进程里在等人工审核的节点：`{}` → `{reviews: [{task_id, run_id, node_id, instruction, expires_at}]}`（按 `expires_at` 排）。
    pub const TASK_REVIEW_LIST: &str = "task.review.list";
    /// 对一条待审项作答：`{run_id, node_id, approved}` → `{resolved}`。`approved: false` 驳回、整次运行失败；已作答、已超时、运行已结束时回 `{resolved: false}`。
    pub const TASK_REVIEW_DECIDE: &str = "task.review.decide";
}

/// 推送事件名。
pub mod events {
    /// 宿主任务引擎里有节点在等人工审核：`data` 同 `task.review.list` 里的一项，广播；超过 `expires_at` 没人作答节点失败（`TASK_ENGINE_REVIEW_TIMEOUT`）。
    pub const TASK_REVIEW_PENDING: &str = "task_review_pending";
}

/// `hello.host.capabilities` 里追加的能力串：列出来的才支持（与方法名同名）。
pub mod capabilities {
    use super::methods;

    /// 宿主一律追加的能力串。
    pub const STATIC: [&str; 2] = [methods::TASK_REVIEW_LIST, methods::TASK_REVIEW_DECIDE];
}

/// 参数与应答字段名。
pub mod fields {
    pub const RUN_ID: &str = "run_id";
    pub const NODE_ID: &str = "node_id";
    pub const APPROVED: &str = "approved";
    pub const REVIEWS: &str = "reviews";
    pub const RESOLVED: &str = "resolved";
}
