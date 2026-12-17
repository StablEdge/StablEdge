//! 回写来源（Q175-D4）的宿主核心：读视图、待处理列表、建草稿、发送、不回写、重试。图形版命令
//! （[`super::issue_writeback`]，只在 GUI 宿主编译）和终端桥（`tui_bridge::manage::issues::writeback`）
//! 共用；业务在 [`crate::issues::intake::writeback`]。发送都经回复队列（先落库再发），这里只改队列状态
//! 并唤醒轮询。写操作全程持账号写守卫（含最后回读视图），与原命令一致。

use rusqlite::Connection;

use super::issue_store::with_store;
use crate::commands::core_host::CoreHost;
use crate::commands::error::CommandResult;
use crate::forge::store::AccountStore;
use crate::issues::forge_credential::{for_github, GithubCredEnv};
use crate::issues::intake::types::IntakeSource;
use crate::issues::intake::writeback_view::{self, IssueWritebackAttention, IssueWritebackView};
use crate::issues::intake::{runtime, settings, writeback};
use crate::issues::{events, store};
use crate::state::AccountScopeToken;

/// 账号写锁里记的操作名（沿用图形版命令名）。
pub(crate) mod ops {
    pub const OPEN: &str = "issue_writeback_open";
    pub const SEND: &str = "issue_writeback_send";
    pub const SKIP: &str = "issue_writeback_skip";
    pub const RETRY: &str = "issue_writeback_retry";
}

/// 以谁的身份发：GitHub 按共用取凭据（与发送同一口径）显示真实的发送身份（代码托管账号），取不到时为
/// `None`；飞书取所选的远端控制账号。令牌只在这里的内存里短暂存在，不进视图。
fn identity(forge: &AccountStore, conn: &Connection, view: &IssueWritebackView) -> Option<String> {
    match view.source? {
        IntakeSource::Github => for_github(conn, &GithubCredEnv { forge: Some(forge) })
            .ok()
            .map(|cred| cred.identity_label()),
        IntakeSource::Feishu => settings::load(conn)
            .ok()
            .map(|s| s.feishu.account_id.trim().to_owned())
            .filter(|id| !id.is_empty()),
        IntakeSource::FeishuProject
        | IntakeSource::Agent
        | IntakeSource::Team
        | IntakeSource::Colleague => None,
        // TODO(P6): 外部平台的发送身份由适配器给（CLI 登录账号 / MCP OAuth 账号）。
        IntakeSource::External(_) => None,
    }
}

/// 一个任务的最新回写视图（含发送身份）。
pub(crate) async fn view_of<H: CoreHost>(
    host: &H,
    issue_id: String,
) -> CommandResult<IssueWritebackView> {
    let forge = host.forge_accounts();
    with_store(host.user_root(), move |conn, _| {
        let mut view = writeback_view::view(conn, &issue_id, store::now_ms())?;
        view.identity = identity(&forge, conn, &view);
        Ok(view)
    })
    .await
}

/// 一个任务的回写情况（只读）。
pub(crate) async fn get<H: CoreHost>(
    host: &H,
    issue_id: String,
) -> CommandResult<IssueWritebackView> {
    view_of(host, issue_id).await
}

/// 回写等本人处理（草稿未发、发送失败）的任务。
pub(crate) async fn attention<H: CoreHost>(
    host: &H,
) -> CommandResult<Vec<IssueWritebackAttention>> {
    with_store(host.user_root(), |conn, _| {
        writeback_view::needs_attention(conn)
    })
    .await
}

/// 本人点「回复来源」：建（或复用）一条回写草稿。
pub(crate) async fn open<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    issue_id: String,
) -> CommandResult<IssueWritebackView> {
    let _guard = host.write_guard(token, ops::OPEN).await?;
    let id = issue_id.clone();
    with_store(host.user_root(), move |conn, _| {
        writeback::open_manual(conn, &id, store::now_ms())
    })
    .await?;
    events::changed(&issue_id);
    view_of(host, issue_id).await
}

/// 本人确认发送（可改过正文）：草稿转 pending，立即唤醒轮询发出。
pub(crate) async fn send<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    effect_id: String,
    body: String,
) -> CommandResult<IssueWritebackView> {
    let _guard = host.write_guard(token, ops::SEND).await?;
    let row = with_store(host.user_root(), move |conn, _| {
        writeback::confirm(conn, &effect_id, &body, store::now_ms())
    })
    .await?;
    runtime::poll_now();
    settled(host, row.issue_id).await
}

/// 本人点「不回写」：草稿或发送失败的回写转 skipped，动态里记一条。
pub(crate) async fn skip<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    effect_id: String,
) -> CommandResult<IssueWritebackView> {
    let _guard = host.write_guard(token, ops::SKIP).await?;
    let row = with_store(host.user_root(), move |conn, _| {
        writeback::skip(conn, &effect_id, store::now_ms())
    })
    .await?;
    settled(host, row.issue_id).await
}

/// 本人对发送失败的回写点「重试」：回到 pending、失败次数清零，立即唤醒轮询。
pub(crate) async fn retry<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    effect_id: String,
) -> CommandResult<IssueWritebackView> {
    let _guard = host.write_guard(token, ops::RETRY).await?;
    let row = with_store(host.user_root(), move |conn, _| {
        writeback::retry(conn, &effect_id, store::now_ms())
    })
    .await?;
    runtime::poll_now();
    settled(host, row.issue_id).await
}

/// 改完队列后广播任务变更并回最新视图。完成回写总挂在任务上，`issue_id` 为空只在数据损坏时。
pub(crate) async fn settled<H: CoreHost>(
    host: &H,
    issue_id: Option<String>,
) -> CommandResult<IssueWritebackView> {
    let issue_id = issue_id.unwrap_or_default();
    events::changed(&issue_id);
    view_of(host, issue_id).await
}

#[cfg(test)]
#[path = "issue_writeback_core_tests.rs"]
mod tests;
