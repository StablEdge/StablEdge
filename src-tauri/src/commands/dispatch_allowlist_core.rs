//! 派发白名单的宿主核心：列表、加入或续期、移出。图形版命令（[`super::dispatch_allowlist`]，只在 GUI
//! 宿主编译）和终端桥（`tui_bridge::manage::issues::allowlist`）共用；业务在 [`crate::team_sync::dispatch_prefs`]（团队版转统一同步，Me 名单恒空）。
//!
//! 三个入口都收 `&AppState`：读写都要连 UB（取同步会话、发 REST），这一层依赖整份宿主状态，不经
//! [`super::core_host::CoreHost`]。写操作仍持账号写守卫（[`guarded`]），与原命令一致。

use crate::commands::core_host::guarded;
use crate::commands::error::CommandResult;
use crate::issues::dispatch_allowlist::DispatchAllowlistView;
use crate::state::{AccountScopeToken, AppState};
use crate::team_sync::dispatch_prefs;

/// 账号写锁里记的操作名（沿用图形版命令名）。
pub(crate) mod ops {
    pub const SET: &str = "dispatch_allowlist_set";
    pub const REMOVE: &str = "dispatch_allowlist_remove";
}

/// 名单：未移出的条目（含已到期），按加入时间倒序。本机没有快照时先向 UB 拉一次。
pub(crate) async fn list(state: &AppState) -> CommandResult<DispatchAllowlistView> {
    dispatch_prefs::list(state)
        .await
        .map_err(dispatch_prefs::to_command_error)
}

/// 加入或续期：`expires_at` 为毫秒，`None` = 不限期。返回写后的名单。
pub(crate) async fn set(
    state: &AppState,
    token: &AccountScopeToken,
    user_uuid: String,
    expires_at: Option<i64>,
) -> CommandResult<DispatchAllowlistView> {
    guarded(
        state,
        token,
        ops::SET,
        dispatch_prefs::set(state, &user_uuid, expires_at),
    )
    .await
}

/// 移出；对方本来就不在名单也算成功。返回写后的名单。
pub(crate) async fn remove(
    state: &AppState,
    token: &AccountScopeToken,
    user_uuid: String,
) -> CommandResult<DispatchAllowlistView> {
    guarded(
        state,
        token,
        ops::REMOVE,
        dispatch_prefs::remove(state, &user_uuid),
    )
    .await
}

#[cfg(test)]
#[path = "dispatch_allowlist_core_tests.rs"]
mod tests;
