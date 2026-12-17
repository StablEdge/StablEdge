//! 外部任务执行封顶（Q315 / Q321）的宿主核心：读状态、「允许」「不允许」「跟随默认」。图形版命令
//! （[`super::issue_exec_cap`]，只在 GUI 宿主编译）和终端桥（`tui_bridge::manage::issues::exec_cap`）共用；
//! 业务在 [`crate::issues::exec_cap_release`]。只在本人确认后调用；Agent 没有对应路由。
//!
//! [`get`] 收 `&AppState`：读之前要按需向 UB 补拉上级关系快照（`refresh_if_stale`），依赖整份宿主状态；
//! 读库本身在泛型的 [`read`] 里。三个写操作走 [`CoreHost`]，写后广播任务变更（让封顶缓存失效）。

use super::issue_store::with_store;
use crate::commands::core_host::CoreHost;
use crate::commands::error::CommandResult;
use crate::issues::codes::IssueError;
use crate::issues::events as issue_events;
use crate::issues::exec_cap_release::{self, IssueExecCapState};
use crate::issues::store::now_ms;
use crate::state::{AccountScopeToken, AppState};
use rusqlite::Connection;

/// 账号写锁里记的操作名（沿用图形版命令名）。
pub(crate) mod ops {
    pub const RELEASE: &str = "issue_exec_cap_release";
    pub const REVOKE: &str = "issue_exec_cap_revoke";
    pub const CLEAR: &str = "issue_exec_cap_clear";
}

/// 任务的执行封顶：非外部任务 `external = false`、`cap = None`。本机收到的同事派任务、上级关系快照
/// 没有或已过期时先向 UB 拉一次（最多等几秒，拉不到按 `relation_unknown`）。
pub(crate) async fn get(state: &AppState, issue_id: String) -> CommandResult<IssueExecCapState> {
    super::team_colleague::refresh_if_stale(state, &issue_id).await;
    read(state, issue_id).await
}

/// 只读本机库里的封顶状态（不补拉关系快照）。
pub(crate) async fn read<H: CoreHost>(
    host: &H,
    issue_id: String,
) -> CommandResult<IssueExecCapState> {
    with_store(host.user_root(), move |conn, _| {
        exec_cap_release::state(conn, &issue_id)
    })
    .await
}

/// 写守卫里改一次封顶并广播这条任务。
async fn change<H, F>(
    host: &H,
    token: &AccountScopeToken,
    operation: &'static str,
    issue_id: String,
    apply: F,
) -> CommandResult<IssueExecCapState>
where
    H: CoreHost,
    F: FnOnce(&Connection, &str, i64) -> Result<IssueExecCapState, IssueError> + Send + 'static,
{
    let _guard = host.write_guard(token, operation).await?;
    let id = issue_id.clone();
    let result = with_store(host.user_root(), move |conn, _| apply(conn, &id, now_ms())).await?;
    issue_events::changed(&issue_id);
    Ok(result)
}

/// 设为允许：执行封顶到 `local_edit`。已经允许的原样返回。
pub(crate) async fn release<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    issue_id: String,
) -> CommandResult<IssueExecCapState> {
    change(host, token, ops::RELEASE, issue_id, |conn, id, now| {
        exec_cap_release::release(conn, id, now)
    })
    .await
}

/// 设为不允许，封顶回到 `no_exec`。已经不允许的原样返回；正在跑的命令不中断。
pub(crate) async fn revoke<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    issue_id: String,
) -> CommandResult<IssueExecCapState> {
    change(host, token, ops::REVOKE, issue_id, |conn, id, now| {
        exec_cap_release::revoke(conn, id, now)
    })
    .await
}

/// 清除手动值、跟随默认。本来就没有手动值的原样返回；下一次放行判定起按默认值。
pub(crate) async fn clear<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    issue_id: String,
) -> CommandResult<IssueExecCapState> {
    change(host, token, ops::CLEAR, issue_id, |conn, id, now| {
        exec_cap_release::clear(conn, id, now)
    })
    .await
}

#[cfg(test)]
#[path = "issue_exec_cap_core_tests.rs"]
mod tests;
