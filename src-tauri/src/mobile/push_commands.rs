//! 推送相关的 Tauri 命令（薄入口）：.p8 导入 / 移除 / 状态、测试通知、离线通知。
//!
//! 选路（中转句柄 vs 直连 APNs）在 [`super::push_route::dispatch`]。
use serde::Serialize;
use specta::Type;
#[cfg(feature = "gui")]
use tauri::{AppHandle, State};

use super::devices::CompanionFile;
use super::feature;
use super::push;
use super::push_route::dispatch;
use super::relay::notify_crypto::Notice;
use super::relay::push_kind::{PushKind, DEFAULT_NOTIFY_KIND};
use super::service::{self, companion_path, emit_devices_changed};
use super::vault::SecretVault;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::flavor::caps::MOBILE_DIRECT_APNS;
use crate::state::{AccountScopeToken, AppState};

const OP_PUSH_KEY_IMPORT: &str = "mobile_push_key_import";
const OP_PUSH_KEY_REMOVE: &str = "mobile_push_key_remove";

const MOBILE_PUSH_KEY_INVALID: &str = "MOBILE_PUSH_KEY_INVALID";
const MOBILE_PUSH_KEY_ID_INVALID: &str = "MOBILE_PUSH_KEY_ID_INVALID";
const MOBILE_PUSH_TEAM_ID_INVALID: &str = "MOBILE_PUSH_TEAM_ID_INVALID";
const MOBILE_PUSH_KEY_SAVE_FAILED: &str = "MOBILE_PUSH_KEY_SAVE_FAILED";
const MOBILE_PUSH_NO_KEY: &str = "MOBILE_PUSH_NO_KEY";
/// 本形态没有桌面直连 APNs（能力位 `MOBILE_DIRECT_APNS`，Me 关）。
const MOBILE_PUSH_DIRECT_UNAVAILABLE: &str = "MOBILE_PUSH_DIRECT_UNAVAILABLE";

#[derive(Debug, Clone, Serialize, Type)]
pub struct MobilePushKeyStatus {
    pub configured: bool,
    pub key_id: Option<String>,
    pub team_id: Option<String>,
    /// 手机 App 的 bundle id（固定）。
    pub topic: String,
    /// 上报过 APNs token 的设备（直连 APNs，需 .p8）。
    pub device_ids: Vec<String>,
    /// 其中走中转的设备（不需要 .p8）。
    pub relay_device_ids: Vec<String>,
    /// 中转回过 410 的设备：推送不可用，等手机重新上报。
    pub gone_device_ids: Vec<String>,
}

fn push_key_status() -> MobilePushKeyStatus {
    let key = service::vault().load().ok().and_then(|bundle| bundle.apns);
    let file = CompanionFile::load(&companion_path());
    MobilePushKeyStatus {
        configured: MOBILE_DIRECT_APNS && key.is_some(),
        key_id: key.as_ref().map(|k| k.key_id.clone()),
        team_id: key.map(|k| k.team_id),
        topic: push::TOPIC.to_owned(),
        device_ids: file.push_tokens.into_keys().collect(),
        relay_device_ids: file.relay_push.into_keys().collect(),
        gone_device_ids: file.push_gone.into_iter().collect(),
    }
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_push_key_status(app: AppHandle) -> CommandResult<MobilePushKeyStatus> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    Ok(push_key_status())
}

/// 导入 Apple Developer 下载的 .p8：校验后存进钥匙串，原文件不再读。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_push_key_import(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    key_id: String,
    team_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<MobilePushKeyStatus> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    let _scope_guard = account_write_guard(&state, &scope_token, OP_PUSH_KEY_IMPORT).await?;
    if !MOBILE_DIRECT_APNS {
        return Err(SerializableError::new(
            MOBILE_PUSH_DIRECT_UNAVAILABLE,
            "Direct APNs push is not available in this edition",
        ));
    }
    push::import_key(&path, &key_id, &team_id).map_err(|error| {
        let (code, message) = match error {
            "key_id" => (
                MOBILE_PUSH_KEY_ID_INVALID,
                "Key ID must be 10 letters or digits",
            ),
            "team_id" => (
                MOBILE_PUSH_TEAM_ID_INVALID,
                "Team ID must be 10 letters or digits",
            ),
            "vault" => (
                MOBILE_PUSH_KEY_SAVE_FAILED,
                "Could not save the key to the keychain",
            ),
            _ => (MOBILE_PUSH_KEY_INVALID, "This is not an APNs .p8 key"),
        };
        SerializableError::new(code, message)
    })?;
    emit_devices_changed();
    Ok(push_key_status())
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_push_key_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<MobilePushKeyStatus> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    let _scope_guard = account_write_guard(&state, &scope_token, OP_PUSH_KEY_REMOVE).await?;
    push::remove_key()
        .map_err(|error| SerializableError::internal(MOBILE_PUSH_KEY_SAVE_FAILED, error))?;
    emit_devices_changed();
    Ok(push_key_status())
}

/// 给所有能收推送的手机发一条测试通知（在线的也发，kind = test），返回逐台结果。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_push_test(
    app: AppHandle,
    title: String,
    body: String,
) -> CommandResult<Vec<push::MobilePushResult>> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    feature::require_enabled(&CompanionFile::load(&companion_path()))?;
    let notice = Notice {
        kind: PushKind::Test,
        title,
        body,
        conversation_id: None,
        need_id: None,
        item_id: None,
        group: None,
        app_id: None,
    };
    dispatch(&notice, false)
        .await
        .map_err(|error| match error.as_str() {
            "no_key" => SerializableError::new(MOBILE_PUSH_NO_KEY, "No push key imported"),
            _ => SerializableError::internal(MOBILE_PUSH_KEY_SAVE_FAILED, error),
        })
}

/// 前端在需要用户处理 / 对话跑完时调用：只发给当前没连着的手机，返回发出份数。
/// `kind` 缺省按 [`DEFAULT_NOTIFY_KIND`]；`need_id` 只在 approval / question 时进密文。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_notify(
    app: AppHandle,
    conversation_id: Option<String>,
    title: String,
    body: String,
    kind: Option<PushKind>,
    need_id: Option<String>,
) -> CommandResult<u32> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    if !feature::beta_enabled() {
        return Ok(0);
    }
    let notice = Notice {
        kind: kind.unwrap_or(DEFAULT_NOTIFY_KIND),
        title,
        body,
        conversation_id,
        need_id,
        // 收件类只由宿主 `push_watch` 推，前端这条路不带条目 id 与合并组。
        item_id: None,
        group: None,
        app_id: None,
    };
    let sent = match dispatch(&notice, true).await {
        Ok(results) => results.iter().filter(|r| r.ok).count(),
        Err(_) => 0,
    };
    Ok(u32::try_from(sent).unwrap_or(u32::MAX))
}
