//! 常驻 / 手动的命令薄入口。无界面插件要能真正接入 Agent 才能设常驻；外置窗口插件只要还装在
//! 本机，未启用也能设（启用时按常驻打开，见 `plugin::window::resident`）。

#[cfg(feature = "gui")]
use tauri::State;

use crate::commands::agent::activation::is_activatable;
use crate::commands::error::CommandResult;
use crate::commands::error::SerializableError;
use crate::commands::scope_guard::account_write_guard;
use crate::plugin::codes::{
    PLUGIN_ACTIVATION_LOCAL_GRANT_REQUIRED, PLUGIN_ACTIVATION_MOBILE_RELAXED,
    PLUGIN_ACTIVATION_NOT_ACTIVATABLE,
};
use crate::plugin::registry::PluginRecord;
use crate::plugin::thread_activation::{PluginThreadActivation, ThreadActivationStatus};
use crate::plugin::window::resident::{self, ResidentList};
use crate::state::AccountScopeToken;
use crate::state::AppState;
use crate::thread_safety::{
    self as thread_host, plugin_guard, THREAD_SAFETY_NOT_FOUND, THREAD_SAFETY_STORAGE_FAILED,
};

const PLUGIN_RESIDENT_SAVE_FAILED: &str = "PLUGIN_RESIDENT_SAVE_FAILED";
const PLUGIN_NOT_ACTIVATABLE: &str = "PLUGIN_NOT_ACTIVATABLE";
const NOT_ACTIVATABLE_AGENT_MESSAGE: &str = "插件未启用，或没有可供 Agent 使用的 Worker 与 Skill";
const NOT_ACTIVATABLE_WINDOW_MESSAGE: &str = "插件未安装或正在卸载";
const SAVE_FAILED_MESSAGE: &str = "常驻插件设置保存失败";

/// 设为常驻的插件 id：无界面插件与外置窗口插件两份名单的并集（见 `plugin::window::resident`）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_resident_list(state: State<'_, AppState>) -> CommandResult<Vec<String>> {
    plugin_resident_list_inner(&state).await
}

/// [`plugin_resident_list`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn plugin_resident_list_inner(state: &AppState) -> CommandResult<Vec<String>> {
    let config = state.user_config.read().await;
    Ok(resident::resident_union(
        &config.resident_plugin_ids,
        &config.resident_window_plugin_ids,
    ))
}

/// 设为常驻前的准入。无界面插件要能真正接入 Agent；外置窗口插件只要还装在本机。
fn admissible(state: &AppState, record: Option<&PluginRecord>, list: ResidentList) -> bool {
    match list {
        ResidentList::Agent => record.is_some_and(|record| is_activatable(state, record)),
        ResidentList::Window => {
            resident::window_resident_admissible(record.map(|record| record.status.as_str()))
        }
    }
}

fn not_activatable_message(list: ResidentList) -> &'static str {
    match list {
        ResidentList::Agent => NOT_ACTIVATABLE_AGENT_MESSAGE,
        ResidentList::Window => NOT_ACTIVATABLE_WINDOW_MESSAGE,
    }
}

/// 把插件设为常驻或改回按需（手动），返回更新后的常驻名单（并集）。
///
/// 按清单分流：外置窗口插件写窗口名单，已启用的设为常驻后当场打开主窗口，未启用的
/// 只记名单、等 `plugin_enable` 时再打开；其余写 Agent 名单。
/// 改回按需不做准入检查并从两份名单里移除，已卸载或已停用的插件也要能拿掉。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_resident_set(
    state: State<'_, AppState>,
    plugin_id: String,
    resident: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<String>> {
    let _scope_guard = account_write_guard(&state, &scope_token, "plugin_resident_set").await?;
    let record = state
        .plugin_manager
        .registry()
        .get(&plugin_id)
        .ok()
        .flatten();
    let list = resident::resident_list_of(record.as_ref());
    if resident && !admissible(&state, record.as_ref(), list) {
        return Err(SerializableError::new(
            PLUGIN_NOT_ACTIVATABLE,
            not_activatable_message(list),
        ));
    }
    let residents = {
        let mut guard = state.user_config.write().await;
        let config = &mut *guard;
        let previous = (
            config.resident_plugin_ids.clone(),
            config.resident_window_plugin_ids.clone(),
        );
        resident::apply_resident_change(
            &mut config.resident_plugin_ids,
            &mut config.resident_window_plugin_ids,
            &plugin_id,
            list,
            resident,
        );
        if let Err(error) = config.save(&state.user_root()) {
            (
                config.resident_plugin_ids,
                config.resident_window_plugin_ids,
            ) = previous;
            tracing::warn!(%error, "failed to save resident plugins");
            return Err(SerializableError::new(
                PLUGIN_RESIDENT_SAVE_FAILED,
                SAVE_FAILED_MESSAGE,
            ));
        }
        resident::resident_union(
            &config.resident_plugin_ids,
            &config.resident_window_plugin_ids,
        )
    };
    if resident && list == ResidentList::Window {
        resident::open_after_set_resident(&state, &plugin_id);
    }
    Ok(residents)
}

/// Q314 卡片上的「接入」（B 方案）：点击时重复校验（可否接入、本电脑授权、手机放宽档），
/// 通过后把插件追加进本对话的登记表；前端随后写 `activatedByThread`，从下一条消息开始生效。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_thread_activate(
    state: State<'_, AppState>,
    thread_id: String,
    plugin_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<PluginThreadActivation> {
    plugin_thread_activate_inner(&state, &thread_id, &plugin_id, &scope_token).await
}

/// [`plugin_thread_activate`] 的主体（两种宿主都编）：终端的插件接入卡（`question.secret_submit`）也走这里。
/// 终端没有前端去写 `activatedByThread`，登记表本身已经让下一条消息生效。
pub(crate) async fn plugin_thread_activate_inner(
    state: &AppState,
    thread_id: &str,
    plugin_id: &str,
    scope_token: &AccountScopeToken,
) -> CommandResult<PluginThreadActivation> {
    let _scope_guard = account_write_guard(state, scope_token, "plugin_thread_activate").await?;
    let root = state.user_root();
    let exists = thread_host::valid_thread_id(thread_id)
        && thread_host::thread_exists(&root, thread_id)
            .map_err(|e| SerializableError::new(THREAD_SAFETY_STORAGE_FAILED, e.to_string()))?;
    if !exists {
        return Err(SerializableError::new(
            THREAD_SAFETY_NOT_FOUND,
            "conversation not found",
        ));
    }
    let verdict = tokio::task::spawn_blocking({
        let root = root.clone();
        let thread_id = thread_id.to_owned();
        let plugin_id = plugin_id.to_owned();
        move || {
            let verdict = crate::plugin::thread_activation::check_thread_activation(
                &root, &thread_id, &plugin_id,
            )?;
            if verdict.status == ThreadActivationStatus::Ready.as_str() {
                plugin_guard::activate_for_thread(&root, &thread_id, &plugin_id)?;
            }
            Ok(verdict)
        }
    })
    .await
    .map_err(|e| SerializableError::new(THREAD_SAFETY_STORAGE_FAILED, e.to_string()))?
    .map_err(|e: rusqlite::Error| {
        SerializableError::new(THREAD_SAFETY_STORAGE_FAILED, e.to_string())
    })?;
    let plugin = verdict.plugin.ok_or_else(|| {
        SerializableError::new(
            PLUGIN_ACTIVATION_NOT_ACTIVATABLE,
            NOT_ACTIVATABLE_AGENT_MESSAGE,
        )
    })?;
    match verdict.status {
        status if status == ThreadActivationStatus::Ready.as_str() => Ok(plugin),
        status if status == ThreadActivationStatus::NeedsLocalGrant.as_str() => {
            Err(SerializableError::new(
                PLUGIN_ACTIVATION_LOCAL_GRANT_REQUIRED,
                "插件需要先在设置里授予本电脑模式",
            ))
        }
        status if status == ThreadActivationStatus::MobileRelaxed.as_str() => {
            Err(SerializableError::new(
                PLUGIN_ACTIVATION_MOBILE_RELAXED,
                "手机放宽档下不能接入本电脑模式插件",
            ))
        }
        _ => Err(SerializableError::new(
            PLUGIN_ACTIVATION_NOT_ACTIVATABLE,
            NOT_ACTIVATABLE_AGENT_MESSAGE,
        )),
    }
}
