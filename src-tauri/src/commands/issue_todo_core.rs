//! 本人对一条任务的写操作核心：删除、恢复、私密、回复、验收、停止、越档决定。图形版命令
//! （[`super::issue_todo`]、`issue_store::command`，只在 GUI 宿主编译）、确认卡宿主执行（经
//! `issue_store::host::review`）和终端桥（`tui_bridge::manage::issues`）共用。
//!
//! 每个操作都走 [`issue_write`]：账号写守卫 → 任务库里执行 → 广播任务变更；写前按同一口径核
//! 「只读镜像不能改」（`ensure_writable`）。操作名沿用图形版命令名。

use crate::commands::core_host::{issue_write, CoreHost};
use crate::commands::error::CommandResult;
use crate::issues::mandate::Policy;
use crate::issues::model::IssueRecord;
use crate::issues::review::{self as issue_review, Reviewer};
use crate::issues::sync_shared::todo::{self as todo_sync, ensure_writable, WriteKind};
use crate::issues::{lifecycle, rows, store};
use crate::state::AccountScopeToken;

/// 账号写锁里记的操作名（沿用图形版命令名）。
pub(crate) mod ops {
    pub const DELETE: &str = "issue_delete";
    pub const RESTORE: &str = "issue_restore";
    pub const SET_PRIVATE: &str = "issue_set_private";
    pub const REPLY: &str = "issue_reply";
    pub const REVIEW: &str = "issue_review";
    pub const STOP: &str = "issue_stop";
    pub const ESCALATION_DECIDE: &str = "issue_escalation_decide";
}

/// 删除本人的待办（软删，未结束的以 cancelled 结束）；同步到 UB 为 DELETE。
pub(crate) async fn delete<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
) -> CommandResult<IssueRecord> {
    issue_write(host, token, ops::DELETE, move |conn, _| {
        let now = store::now_ms();
        todo_sync::delete(conn, &id, now)?;
        Ok(rows::get(conn, &id, now)?.record)
    })
    .await
}

/// 恢复已删除的待办：删除前未结束的重新打开（空闲），已结束的保持结束。
pub(crate) async fn restore<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
) -> CommandResult<IssueRecord> {
    issue_write(host, token, ops::RESTORE, move |conn, _| {
        let now = store::now_ms();
        todo_sync::restore(conn, &id, now)?;
        Ok(rows::get(conn, &id, now)?.record)
    })
    .await
}

/// 标 / 取消私密：随同步上传，拉回后保留。
pub(crate) async fn set_private<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
    is_private: bool,
) -> CommandResult<IssueRecord> {
    issue_write(host, token, ops::SET_PRIVATE, move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Privacy)?;
        let now = store::now_ms();
        todo_sync::set_private(conn, &id, is_private, now)?;
        Ok(rows::get(conn, &id, now)?.record)
    })
    .await
}

/// 本人补充说明或回答提问。
pub(crate) async fn reply<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
    text: String,
) -> CommandResult<IssueRecord> {
    issue_write(host, token, ops::REPLY, move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Execution)?;
        lifecycle::reply(conn, &id, &text, store::now_ms())
    })
    .await
}

/// 本人验收：通过或打回。
pub(crate) async fn review<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
    accept: bool,
    reason: String,
) -> CommandResult<IssueRecord> {
    issue_write(host, token, ops::REVIEW, move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Execution)?;
        issue_review::review(
            conn,
            &id,
            &Reviewer::SelfUser,
            accept,
            &reason,
            &Policy::current(),
            store::now_ms(),
        )
    })
    .await
}

/// 停止：结束为 cancelled 并撤回授权，之后不能被消息唤醒。
pub(crate) async fn stop<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
    reason: String,
) -> CommandResult<IssueRecord> {
    issue_write(host, token, ops::STOP, move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Execution)?;
        lifecycle::stop(conn, &id, &reason, store::now_ms())
    })
    .await
}

/// 本人批准或驳回被拦下的越档动作。只有宿主命令 `issue_escalation_decide` 调这里：批准会补签授权或
/// 发一次性放行（Q196），终端桥拿得到的回环口令不算本人亲手操作，所以桥只能调 [`escalation_deny`]。
pub(crate) async fn escalation_decide<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
    approve: bool,
) -> CommandResult<IssueRecord> {
    decide(host, token, id, approve).await
}

/// 只驳回被拦下的越档动作（终端桥 `issues.escalation.decide` 的 `approve: false`）。
pub(crate) async fn escalation_deny<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
) -> CommandResult<IssueRecord> {
    decide(host, token, id, false).await
}

async fn decide<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    id: String,
    approve: bool,
) -> CommandResult<IssueRecord> {
    issue_write(host, token, ops::ESCALATION_DECIDE, move |conn, _| {
        ensure_writable(conn, &id, WriteKind::Execution)?;
        issue_review::decide_escalation(conn, &id, approve, &Policy::current(), store::now_ms())
    })
    .await
}

#[cfg(test)]
#[path = "issue_todo_core_tests.rs"]
mod tests;
