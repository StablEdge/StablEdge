//! 对话安全档的桌面命令（docs/mode/手机安全档契约.md §7.10）：只做参数校验与错误码映射，
//! 状态与写入全在 `crate::thread_safety`。
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, State};

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::thread_safety::{
    self as host, global, plugin_guard,
    write::{write, WriteError, WriteOp, WriteRequest},
    Initiator, Level, Reason, Snapshot, StateView, THREAD_SAFETY_GLOBAL_WRITE_FAILED,
    THREAD_SAFETY_INVALID_LEVEL, THREAD_SAFETY_NOT_FOUND, THREAD_SAFETY_STORAGE_FAILED,
};

fn map_write(error: WriteError) -> SerializableError {
    match error {
        WriteError::Storage(detail) => SerializableError::new(THREAD_SAFETY_STORAGE_FAILED, detail),
        WriteError::Global(detail) => {
            SerializableError::new(THREAD_SAFETY_GLOBAL_WRITE_FAILED, detail)
        }
    }
}

fn parse_level(raw: &str) -> CommandResult<Level> {
    Level::parse(raw).ok_or_else(|| {
        SerializableError::new(THREAD_SAFETY_INVALID_LEVEL, format!("unknown level {raw}"))
    })
}

fn require_thread(state: &AppState, thread_id: &str) -> CommandResult<()> {
    let exists = host::valid_thread_id(thread_id)
        && host::thread_exists(&state.user_root(), thread_id)
            .map_err(|e| SerializableError::new(THREAD_SAFETY_STORAGE_FAILED, e.to_string()))?;
    if exists {
        Ok(())
    } else {
        Err(SerializableError::new(
            THREAD_SAFETY_NOT_FOUND,
            "conversation not found",
        ))
    }
}

/// 桌面本机修改一个对话的档位：不签名、不 challenge、不看开关与插件、不写审计。
#[tauri::command]
#[specta::specta]
pub async fn thread_safety_set(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    level: String,
    scope_token: AccountScopeToken,
) -> CommandResult<StateView> {
    let _scope = account_write_guard(&state, &scope_token, "thread_safety_set").await?;
    let level = parse_level(&level)?;
    require_thread(&state, &thread_id)?;
    let request = WriteRequest {
        thread_id,
        op: WriteOp::Set(level),
        initiator: Initiator::Desktop,
        reason: Reason::Set,
        mobile: None,
    };
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    write(&state, request).await.map_err(map_write)
}

/// 全量镜像（与手机全部 `thread.safety.get` 的 ack 同结构）。
#[tauri::command]
#[specta::specta]
pub async fn thread_safety_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<Snapshot> {
    // 账号切换期间不读：镜像要对得上当前账号的 user.db。
    let _scope = account_write_guard(&state, &scope_token, "thread_safety_snapshot").await?;
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    Ok(host::snapshot(&state))
}

/// 分叉：只复制来源对话 `source="desktop"` 的行（§7.13）。
#[tauri::command]
#[specta::specta]
pub async fn thread_safety_inherit(
    app: AppHandle,
    state: State<'_, AppState>,
    source_id: String,
    target_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<StateView> {
    let _scope = account_write_guard(&state, &scope_token, "thread_safety_inherit").await?;
    require_thread(&state, &source_id)?;
    require_thread(&state, &target_id)?;
    let request = WriteRequest {
        thread_id: target_id,
        op: WriteOp::Inherit { from: source_id },
        initiator: Initiator::Host,
        reason: Reason::Inherited,
        mobile: None,
    };
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    write(&state, request).await.map_err(map_write)
}

/// 全局默认的唯一写入入口（设置页、菜单底部开关）：宿主 PUT sidecar，成功后广播。
#[tauri::command]
#[specta::specta]
pub async fn thread_safety_global_set(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<StateView> {
    let _scope = account_write_guard(&state, &scope_token, "thread_safety_global_set").await?;
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    global::set_global(
        &state,
        Level::from_enabled(enabled),
        Initiator::Desktop,
        None,
    )
    .await
    .map_err(map_write)
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSafetyImportEntry {
    pub thread_id: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct ThreadSafetyImportResult {
    pub imported: u32,
}

/// 前端旧持久化 `se_thread_safety_v1` 的一次性导入（§9.4）；已导入过返回 0。
#[tauri::command]
#[specta::specta]
pub async fn thread_safety_import(
    app: AppHandle,
    state: State<'_, AppState>,
    entries: Vec<ThreadSafetyImportEntry>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadSafetyImportResult> {
    let _scope = account_write_guard(&state, &scope_token, "thread_safety_import").await?;
    let entries = entries
        .into_iter()
        .map(|e| (e.thread_id, Level::from_enabled(e.enabled)))
        .collect();
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    let imported = host::write::import(&state, entries)
        .await
        .map_err(map_write)?;
    Ok(ThreadSafetyImportResult {
        imported: imported as u32,
    })
}

/// 桌面对话的插件登记（§7.8.1），由持有该对话焦点的窗口上报；不触发任何状态变化。
#[tauri::command]
#[specta::specta]
pub async fn plugin_thread_activation_sync(
    state: State<'_, AppState>,
    thread_key: String,
    plugin_ids: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope = account_write_guard(&state, &scope_token, "plugin_thread_activation_sync").await?;
    let root = state.user_root();
    tokio::task::spawn_blocking(move || {
        plugin_guard::sync_registry(&root, &thread_key, &plugin_ids)
    })
    .await
    .map_err(|e| SerializableError::new(THREAD_SAFETY_STORAGE_FAILED, e.to_string()))?
    .map_err(|e| SerializableError::new(THREAD_SAFETY_STORAGE_FAILED, e.to_string()))
}
