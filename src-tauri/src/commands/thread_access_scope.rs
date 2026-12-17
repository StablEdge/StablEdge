//! 对话访问范围的桌面命令：只做参数校验与错误码映射，状态与写入全在
//! `crate::thread_access_scope`。
use tauri::{AppHandle, State};

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::thread_access_scope::{
    self as host,
    write::{inherit, require_thread, write, WriteError, WriteOp, WriteRequest},
    ScopeValue, Snapshot, StateView, THREAD_ACCESS_SCOPE_INVALID_VALUE,
    THREAD_ACCESS_SCOPE_NOT_FOUND, THREAD_ACCESS_SCOPE_STORAGE_FAILED,
};

const STATE_UNAVAILABLE: &str = "thread access scope state is unavailable";
const CONVERSATION_NOT_FOUND: &str = "conversation not found";

fn map_write(error: WriteError) -> SerializableError {
    match error {
        WriteError::Storage(detail) => {
            SerializableError::new(THREAD_ACCESS_SCOPE_STORAGE_FAILED, detail)
        }
        WriteError::NotFound => {
            SerializableError::new(THREAD_ACCESS_SCOPE_NOT_FOUND, CONVERSATION_NOT_FOUND)
        }
    }
}

fn parse_scope(raw: &str) -> CommandResult<ScopeValue> {
    ScopeValue::parse(raw).ok_or_else(|| {
        SerializableError::new(
            THREAD_ACCESS_SCOPE_INVALID_VALUE,
            format!("unknown scope {raw}"),
        )
    })
}

/// 改一个对话的文件访问范围。设的值与全局相同即回到跟随全局。
#[tauri::command]
#[specta::specta]
pub async fn thread_access_scope_set(
    _app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    scope: String,
    scope_token: AccountScopeToken,
) -> CommandResult<StateView> {
    let _account = account_write_guard(&state, &scope_token, "thread_access_scope_set").await?;
    let scope = parse_scope(&scope)?;
    require_thread(&state.user_root(), &thread_id).map_err(map_write)?;
    let request = WriteRequest {
        thread_id,
        op: WriteOp::Set(scope),
    };
    write(&state, request).await.map_err(map_write)
}

/// 全量镜像：所有单独设过访问范围的对话。
#[tauri::command]
#[specta::specta]
pub async fn thread_access_scope_snapshot(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<Snapshot> {
    // 账号切换期间不读：镜像要对得上当前账号的 user.db。
    let _account =
        account_write_guard(&state, &scope_token, "thread_access_scope_snapshot").await?;
    host::snapshot_at(&state.user_root()).ok_or_else(|| {
        SerializableError::new(THREAD_ACCESS_SCOPE_STORAGE_FAILED, STATE_UNAVAILABLE)
    })
}

/// 分叉：新对话照抄来源对话的覆盖；抄不成就把新对话固定成受限（宁紧勿松）。
/// 返回错误表示连受限也没写进去，前端据此拦住这次分叉。
#[tauri::command]
#[specta::specta]
pub async fn thread_access_scope_inherit(
    _app: AppHandle,
    state: State<'_, AppState>,
    source_id: String,
    target_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<StateView> {
    let _account = account_write_guard(&state, &scope_token, "thread_access_scope_inherit").await?;
    inherit(&state, &source_id, &target_id)
        .await
        .map_err(map_write)
}
