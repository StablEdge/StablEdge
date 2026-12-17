//! 派发白名单（设置页「哪些同事派来的任务默认允许运行命令、联网」）的宿主命令：薄入口，业务在
//! [`crate::team_sync::dispatch_prefs`]。只由本人在设置页操作；Agent 没有对应路由。白名单不决定任务能不能派、
//! 能不能收到。写操作在线执行，成功后广播 `sync_domain_updated{domain:"dispatch_prefs"}`。

use super::dispatch_allowlist_core as core;
use crate::commands::error::CommandResult;
use crate::issues::dispatch_allowlist::DispatchAllowlistView;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 名单：未移出的条目（含已到期），按加入时间倒序；`expired` 由宿主按修正过偏差的时钟判。
#[tauri::command]
#[specta::specta]
pub async fn dispatch_allowlist_list(
    state: State<'_, AppState>,
) -> CommandResult<DispatchAllowlistView> {
    core::list(state.inner()).await
}

/// 加入或续期（同一条命令）。`expires_at` 为毫秒，`null` = 不限期；不晚于当前时间直接报
/// `DISPATCH_ALLOWLIST_EXPIRES_INVALID`，不请求 UB。返回写后的名单。
#[tauri::command]
#[specta::specta]
pub async fn dispatch_allowlist_set(
    state: State<'_, AppState>,
    user_uuid: String,
    expires_at: Option<i64>,
    scope_token: AccountScopeToken,
) -> CommandResult<DispatchAllowlistView> {
    core::set(state.inner(), &scope_token, user_uuid, expires_at).await
}

/// 移出；对方本来就不在名单也算成功。返回写后的名单。
#[tauri::command]
#[specta::specta]
pub async fn dispatch_allowlist_remove(
    state: State<'_, AppState>,
    user_uuid: String,
    scope_token: AccountScopeToken,
) -> CommandResult<DispatchAllowlistView> {
    core::remove(state.inner(), &scope_token, user_uuid).await
}
