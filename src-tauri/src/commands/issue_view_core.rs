//! 任务的只读宿主核心：列表、收件箱、详情、执行进度、派出记录、外部审计待上传数。图形版命令
//! （`issue_store::command`、[`super::issue_dispatch_records`]、[`super::issue_ext_audit`]，只在 GUI 宿主
//! 编译）和终端桥（`tui_bridge::manage::issues`）共用。只读本机库，不拿账号写锁、不广播。

use serde::Serialize;

use super::issue_store::with_store;
use crate::commands::core_host::CoreHost;
use crate::commands::error::{CommandResult, SerializableError};
use crate::issues::codes::{IssueError, ISSUE_STORE_FAILED};
use crate::issues::colleague::dispatch_records::{self as records, IssueDispatchRecord};
use crate::issues::model::{IssueDetail, IssueInbox, IssueRecord};
use crate::issues::progress::{self as issue_progress, IssueProgress};
use crate::issues::team_platform::{audit_backlog, AuditBacklog};
use crate::issues::{rows, service, store};

/// 读审计队列的阻塞任务没跑完（被取消或 panic）时的说明。
const MESSAGE_AUDIT_READ_FAILED: &str = "读取审计队列失败";

/// 待上传积压。没有任务库（新账号）时全 0。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct IssueExtAuditPendingCount {
    /// 还没发完的审计行（含 4501 挂起、账号 / 企业对不上暂不发的）。
    pub audit: i64,
    /// 还留在本机等上传的上下文包。
    pub context: i64,
    /// 这些包在本机占的字节数（gzip 后）。
    pub context_bytes: i64,
    /// 因 4501（未实名）挂起的审计行 + 上下文包的条数。
    pub blocked_real_name: i64,
}

/// 全部任务（`open_only` 时只列未结束的），按优先级、创建时间排。
pub(crate) async fn list<H: CoreHost>(
    host: &H,
    open_only: bool,
) -> CommandResult<Vec<IssueRecord>> {
    with_store(host.user_root(), move |conn, _| {
        rows::list(conn, open_only, store::now_ms())
    })
    .await
}

/// 收件箱：只含「需要我处理」的任务，计数等于列表长度。
pub(crate) async fn inbox<H: CoreHost>(host: &H) -> CommandResult<IssueInbox> {
    with_store(host.user_root(), |conn, _| {
        service::inbox(conn, store::now_ms())
    })
    .await
}

/// 一条任务的详情（关联、历史、授权、待办上云状态）。
pub(crate) async fn detail<H: CoreHost>(host: &H, id: String) -> CommandResult<IssueDetail> {
    with_store(host.user_root(), move |conn, _| {
        service::detail(conn, &id, store::now_ms())
    })
    .await
}

/// 执行进度摘要：负责对话最新的计划清单；没报计划时只给最近一次动作时间。
pub(crate) async fn progress<H: CoreHost>(
    host: &H,
    issue_id: String,
) -> CommandResult<IssueProgress> {
    with_store(host.user_root(), move |conn, root| {
        let user_db = crate::storage::db::open_user_db(root).ok();
        issue_progress::read(conn, user_db.as_ref(), &issue_id, store::now_ms())
    })
    .await
}

/// 派出记录，新的在前；`issue_id` 给了只看那一条任务，为空看全部。
pub(crate) async fn dispatch_records<H: CoreHost>(
    host: &H,
    issue_id: Option<String>,
) -> CommandResult<Vec<IssueDispatchRecord>> {
    with_store(host.user_root(), move |conn, _| {
        records::list(conn, issue_id.as_deref())
    })
    .await
}

fn command_error(error: IssueError) -> SerializableError {
    SerializableError::new(error.code, error.message)
}

/// 积压由团队版的外部审批队列算（Me 档恒为 0）。
fn count(user_root: &std::path::Path) -> Result<IssueExtAuditPendingCount, IssueError> {
    let AuditBacklog {
        audit,
        context,
        context_bytes,
        blocked_real_name,
    } = audit_backlog(user_root)?;
    Ok(IssueExtAuditPendingCount {
        audit,
        context,
        context_bytes,
        blocked_real_name,
    })
}

/// 本机待上传的审计行与上下文包数（只读，不动队列）。
pub(crate) async fn ext_audit_pending<H: CoreHost>(
    host: &H,
) -> CommandResult<IssueExtAuditPendingCount> {
    let user_root = host.user_root();
    tokio::task::spawn_blocking(move || count(&user_root))
        .await
        .map_err(|_| SerializableError::new(ISSUE_STORE_FAILED, MESSAGE_AUDIT_READ_FAILED))?
        .map_err(command_error)
}

#[cfg(test)]
#[path = "issue_view_core_tests.rs"]
mod tests;
