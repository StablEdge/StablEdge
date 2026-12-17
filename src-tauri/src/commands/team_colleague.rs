//! 登记点（me-strip [registry]）：命令层里经 UB 的同事派任务（Q175-D6，Q-604 乙）。
//!
//! 团队版转到被剥的 `issue_colleague_dispatch_entry`（派给同事）与 `issue_colleague_relation`
//! （同事派来的任务的上级关系快照）。StablEdge Me 没有同事派任务：派给同事按开关关着回
//! `ISSUE_COLLEAGUE_DISABLED`，关系快照不拉（判定按「不知道」走，和拉不到一样）。

use crate::commands::error::CommandResult;
#[cfg(feature = "me")]
use crate::commands::error::SerializableError;
use crate::issues::colleague::model::IssueReassignInput;
use crate::issues::model::{IssueDeliveryClaim, IssueRecord};
use crate::state::{AccountScopeToken, AppState};

/// 派给同事（`issue_reassign` 的 `kind = colleague`，开关已在调用方查过）。
#[cfg(not(feature = "me"))]
pub(crate) async fn to_colleague(
    state: &AppState,
    id: String,
    input: IssueReassignInput,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    super::issue_colleague_dispatch_entry::to_colleague(state, id, input, scope_token).await
}

#[cfg(feature = "me")]
pub(crate) async fn to_colleague(
    _: &AppState,
    _: String,
    _: IssueReassignInput,
    _: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    let e = crate::issues::colleague::assign::disabled();
    Err(SerializableError::new(e.code, e.message))
}

/// Agent 开工或续跑：同事派来的任务重新拉一次上级关系（定「允许运行命令和联网」的默认值）。
pub(crate) async fn refresh_for_claim(state: &AppState, claim: &IssueDeliveryClaim) {
    #[cfg(not(feature = "me"))]
    super::issue_colleague_relation::refresh_for_claim(state, claim).await;
    #[cfg(feature = "me")]
    let _ = (state, claim);
}

/// 读执行封顶前：本机收到的同事派任务、快照没有或已过期时先拉一次。
pub(crate) async fn refresh_if_stale(state: &AppState, issue_id: &str) {
    #[cfg(not(feature = "me"))]
    super::issue_colleague_relation::refresh_if_stale(state, issue_id).await;
    #[cfg(feature = "me")]
    let _ = (state, issue_id);
}

/// 快照旧了时由判定路径请这里后台再拉一次（启动时装一次）。
pub(crate) fn install_refresher() {
    #[cfg(not(feature = "me"))]
    super::issue_colleague_relation::install_refresher();
}
