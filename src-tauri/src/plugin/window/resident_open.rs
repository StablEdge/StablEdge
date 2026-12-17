//! 外置窗口插件「常驻 / 手动」相关的几处开窗（图形版），从 `resident.rs` 原样移出；
//! 分流、准入与开不开窗的纯判定仍在 [`super::resident`]。

use tauri::AppHandle;

use super::gesture::UserGesture;
use super::main_window::{self, record_windows};
use super::resident::{
    opens_after_enable, opens_when_set_resident, windows_to_reopen, ENABLE_OPEN_GESTURE,
    ENABLE_OPEN_TAKES_FOCUS, REOPEN_AFTER_GRANT_GESTURE, REOPEN_AFTER_GRANT_TAKES_FOCUS,
    RESIDENT_SET_GESTURE, RESIDENT_SET_TAKES_FOCUS,
};
use crate::ipc::constants::windows::MAIN;
use crate::state::AppState;

/// 宿主代用户打开时跟随的「打开者」（与随启动一致）。
const HOST_OPENER: &str = MAIN;
const OPEN_REASON_RESIDENT_SET: &str = "resident_set";
const OPEN_REASON_PERMISSION_GRANTED: &str = "permission_granted";
const OPEN_REASON_PLUGIN_ENABLED: &str = "plugin_enabled";

fn registered_main_window_ids(state: &AppState, plugin_id: &str) -> Vec<String> {
    match state.plugin_manager.registry().get(plugin_id) {
        Ok(Some(record)) => main_window::main_window_ids(record_windows(&record)),
        _ => Vec::new(),
    }
}

/// 打开插件的这些窗口；失败只记日志，不影响调用方。
fn open_windows(
    state: &AppState,
    plugin_id: &str,
    window_ids: &[String],
    focus: bool,
    gesture: UserGesture,
    reason: &'static str,
) {
    let Some(app) = super::app_handle() else {
        return;
    };
    for window_id in window_ids {
        let opened = super::ops::open_declared(
            app,
            state,
            plugin_id,
            window_id,
            HOST_OPENER,
            focus,
            gesture,
        );
        if let Err(error) = opened {
            tracing::warn!(
                plugin_id,
                window_id = %window_id,
                code = %error.code,
                reason,
                "plugin main window open failed"
            );
        }
    }
}

/// 外置窗口插件刚被设为常驻：已启用就当场打开它的全部主窗口；未启用不开（也不记日志），
/// 留给 [`open_after_enable`]。
pub(crate) fn open_after_set_resident(state: &AppState, plugin_id: &str) {
    let Ok(Some(record)) = state.plugin_manager.registry().get(plugin_id) else {
        return;
    };
    if !opens_when_set_resident(&record.status) {
        return;
    }
    let window_ids = main_window::main_window_ids(record_windows(&record));
    open_windows(
        state,
        plugin_id,
        &window_ids,
        RESIDENT_SET_TAKES_FOCUS,
        RESIDENT_SET_GESTURE,
        OPEN_REASON_RESIDENT_SET,
    );
}

/// 用户命令 `plugin_enable` 成功后：插件在窗口常驻名单里就打开它的全部主窗口。
///
/// 只挂在用户命令上，不进 `plugin::enable_flow`（远端 agent 也走那条流程，不该替用户开窗）。
/// 不看「本次运行内用户关过」的标记：它只约束随启动打开，点启用是用户的明确操作。
pub(crate) async fn open_after_enable(state: &AppState, plugin_id: &str) {
    let resident = {
        let config = state.user_config.read().await;
        opens_after_enable(&config.resident_window_plugin_ids, plugin_id)
    };
    if !resident {
        return;
    }
    let window_ids = registered_main_window_ids(state, plugin_id);
    open_windows(
        state,
        plugin_id,
        &window_ids,
        ENABLE_OPEN_TAKES_FOCUS,
        ENABLE_OPEN_GESTURE,
        OPEN_REASON_PLUGIN_ENABLED,
    );
}

/// 可选权限变更：先记下要重开的主窗口，再照旧关掉该插件全部窗口（旧窗口带着旧能力快照）。
pub(crate) fn close_for_permission_change(
    state: &AppState,
    plugin_id: &str,
    granted: bool,
) -> Vec<String> {
    let main_ids = if granted {
        registered_main_window_ids(state, plugin_id)
    } else {
        Vec::new()
    };
    let reopen = windows_to_reopen(granted, main_ids, |window_id| {
        super::find_open(plugin_id, window_id).is_some()
    });
    super::cleanup::close_for_plugin(plugin_id);
    reopen
}

/// 授予权限、旧会话作废之后，按新授权重开关窗前开着的主窗口。
pub(crate) fn reopen_after_grant(state: &AppState, plugin_id: &str, window_ids: &[String]) {
    open_windows(
        state,
        plugin_id,
        window_ids,
        REOPEN_AFTER_GRANT_TAKES_FOCUS,
        REOPEN_AFTER_GRANT_GESTURE,
        OPEN_REASON_PERMISSION_GRANTED,
    );
}

/// 先做一次性迁移，再读出窗口常驻名单。`user_config` 是异步锁，名单在这里读好交给同步的
/// [`super::autostart::run_once`]。
async fn startup_resident_ids(state: &AppState) -> Vec<String> {
    if !super::autostart::signed_in(state) {
        return Vec::new();
    }
    super::resident_migration::migrate_legacy_autostart(state).await;
    state
        .user_config
        .read()
        .await
        .resident_window_plugin_ids
        .clone()
}

/// 登录完成、账号作用域就绪后调用：宿主核对确实已登录后开登录闸门，再打开当前账号常驻外置窗口
/// 插件的主窗口（同一作用域只一次）。没登录（含强制改密）什么都不做，闸门保持原样。
pub(crate) async fn open_on_startup(app: &AppHandle, state: &AppState) {
    let ticket = super::auth_gate::ticket();
    if !super::auth_gate::host_signed_in(state).await || !super::auth_gate::open_with(ticket) {
        return;
    }
    let resident_ids = startup_resident_ids(state).await;
    super::autostart::run_once(app, state, &resident_ids);
}
