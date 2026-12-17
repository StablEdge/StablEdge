//! 常驻外置窗口插件随应用启动打开主窗口（用户 11-14 定，取代 11-01 关于随启动需单独授权的部分）。
//!
//! - 随不随启动由用户在设置页选「常驻 / 手动」决定（名单见 [`super::resident`]），不再读
//!   `windows[].open_on_startup`，也不再要求单独授予 `ui.window.autostart`；
//! - 只在登录完成、账号作用域就绪后打开一次（`auth_apply_active_identity` 返回前，或主窗口进入
//!   主界面时的 `plugin_window_auth_gate(true)`；两处都先经宿主核对已登录）；
//! - 条件：插件在窗口常驻名单里、该窗口是它锚定 workspace 的主窗口、插件 enabled、
//!   `ui.window` 已授权、不是任意网页窗口、本次运行内没有被用户关闭过；
//! - 用户关闭即真正关闭（没有 beforeclose），本次运行内不再拉起，下次启动照常打开；
//! - 撤销授权立即生效（权限变更会关窗），下次启动不再打开；
//! - 切账号后按新账号的名单与授权重新判断（名单按账号存）；
//! - 登录闸门（[`super::auth_gate`]）关闸时清掉「已跑过」记录，重新登录同一账号也会再开一次。
//!
//! 随启动打开的窗口不抢焦点。

use std::collections::HashSet;
#[cfg(feature = "gui")]
use std::sync::atomic::Ordering;
use std::sync::{LazyLock, Mutex, MutexGuard};

#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager};

#[cfg(feature = "gui")]
use super::gesture::UserGesture;
#[cfg(feature = "gui")]
use super::main_window::{is_main_window, record_windows};
#[cfg(feature = "gui")]
use crate::ipc::constants::windows::MAIN;
#[cfg(feature = "gui")]
use crate::plugin::manifest::PluginWindowContribution;
#[cfg(feature = "gui")]
use crate::plugin::registry::{PluginRecord, STATUS_ENABLED};
#[cfg(feature = "gui")]
use crate::plugin::registry_permissions::PERMISSION_UI_WINDOW;
#[cfg(feature = "gui")]
use crate::state::AppState;

/// 随启动打开的窗口不抢焦点（用户可能正在别的应用里工作）。
#[cfg(feature = "gui")]
pub(crate) const AUTOSTART_TAKES_FOCUS: bool = false;
/// 随启动是宿主在登录后自动打开，用户这一刻没有点任何东西，不算手势。
#[cfg(feature = "gui")]
pub(crate) const AUTOSTART_GESTURE: UserGesture = UserGesture::Absent;
/// 随启动打开时窗口所跟随的「打开者」。
#[cfg(feature = "gui")]
const AUTOSTART_OPENER: &str = MAIN;

#[derive(Default)]
struct AutostartState {
    /// 已跑过的作用域：`{user_hash}#{revision}`。同一作用域只跑一次（每个窗口启动都会 apply）。
    ran_scopes: HashSet<String>,
    /// 本次运行内被用户关闭的窗口：`(user_hash, plugin_id, window_id)`。
    #[cfg(feature = "gui")]
    user_closed: HashSet<(String, String, String)>,
}

static STATE: LazyLock<Mutex<AutostartState>> = LazyLock::new(Mutex::default);

fn state() -> MutexGuard<'static, AutostartState> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl AutostartState {
    /// 只清「已跑过的作用域」；用户亲手关掉的窗口照旧记着。
    fn forget_scopes(&mut self) {
        self.ran_scopes.clear();
    }
}

/// 登录闸门关闸时调用：之后再登录（哪怕是同一作用域）会重新按常驻名单打开。
pub(super) fn forget_ran_scopes() {
    state().forget_scopes();
}

#[cfg(feature = "gui")]
fn scope_key(user_hash: &str, revision: u64) -> String {
    format!("{user_hash}#{revision}")
}

/// 该作用域是否第一次运行；返回 `true` 后即记为已运行。
#[cfg(feature = "gui")]
fn claim_scope(user_hash: &str, revision: u64) -> bool {
    state().ran_scopes.insert(scope_key(user_hash, revision))
}

#[cfg(feature = "gui")]
fn closed_by_user(user_hash: &str, plugin_id: &str, window_id: &str) -> bool {
    state().user_closed.contains(&(
        user_hash.to_string(),
        plugin_id.to_string(),
        window_id.to_string(),
    ))
}

/// 用户关闭了窗口（任何窗口都记，随启动打开的那次才会用到）。
#[cfg(feature = "gui")]
pub(crate) fn note_user_closed(plugin_id: &str, window_id: &str) {
    let Some(app) = super::app_handle() else {
        return;
    };
    let Some(app_state) = app.try_state::<AppState>() else {
        return;
    };
    state().user_closed.insert((
        app_state.user_hash(),
        plugin_id.to_string(),
        window_id.to_string(),
    ));
}

/// 判定一个窗口要不要随启动打开所需的事实；窗口本身的属性另由 [`should_open`] 读。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Copy)]
struct AutostartFacts {
    /// 插件在当前账号的窗口常驻名单里。
    resident: bool,
    /// 该窗口是它锚定 workspace 的主窗口。
    main_window: bool,
    enabled: bool,
    window_granted: bool,
    closed_by_user: bool,
}

/// 纯判定：该窗口这次是否应随启动打开。
#[cfg(feature = "gui")]
fn should_open(window: &PluginWindowContribution, facts: AutostartFacts) -> bool {
    facts.resident
        && facts.main_window
        && facts.enabled
        && facts.window_granted
        && !requires_user_activation(window)
        && !facts.closed_by_user
}

/// 任意网页（`web_any`）窗口只能由用户手势打开，随启动一律不开。
#[cfg(feature = "gui")]
fn requires_user_activation(window: &PluginWindowContribution) -> bool {
    window
        .content
        .as_ref()
        .is_some_and(|web| web.kind == crate::plugin::manifest::PluginWindowWebKind::WebAny)
}

#[cfg(feature = "gui")]
fn candidates(
    state: &AppState,
    record: &PluginRecord,
    user_hash: &str,
    resident_ids: &[String],
) -> Vec<String> {
    let resident = resident_ids.contains(&record.plugin_id);
    if !resident {
        return Vec::new();
    }
    let windows = record_windows(record);
    windows
        .iter()
        .filter(|window| {
            let content = window.content();
            let workspace_id = content.anchor_workspace();
            should_open(
                window,
                AutostartFacts {
                    resident,
                    main_window: is_main_window(windows, window),
                    enabled: record.status == STATUS_ENABLED,
                    window_granted: super::ops::granted(
                        state,
                        &record.plugin_id,
                        workspace_id,
                        PERMISSION_UI_WINDOW,
                    ),
                    closed_by_user: closed_by_user(user_hash, &record.plugin_id, &window.id),
                },
            )
        })
        .map(|window| window.id.clone())
        .collect()
}

/// 当前是否已登录；未登录（设备默认作用域）既不迁移也不打开。
/// 没有账号登录能力的形态只有设备默认作用域，它就是用户自己的作用域，按已登录算。
#[cfg(feature = "gui")]
pub(crate) fn signed_in(state: &AppState) -> bool {
    !crate::flavor::caps::ACCOUNT_LOGIN
        || state.auth.load_active_identity().ok().flatten().is_some()
}

/// 账号作用域就绪后调用；同一作用域只执行一次。`resident_ids` 为当前账号的窗口常驻名单
/// （由 `resident_open::startup_resident_ids` 读出）。
#[cfg(feature = "gui")]
pub(crate) fn run_once(app: &AppHandle, state: &AppState, resident_ids: &[String]) {
    if !signed_in(state) {
        return;
    }
    let user_hash = state.user_hash();
    let revision = state.account_scope_revision.load(Ordering::Acquire);
    if !claim_scope(&user_hash, revision) {
        return;
    }
    let records = match state.plugin_manager.registry().list() {
        Ok(records) => records,
        Err(error) => {
            tracing::warn!(%error, "plugin window autostart skipped: registry unavailable");
            return;
        }
    };
    for record in records {
        for window_id in candidates(state, &record, &user_hash, resident_ids) {
            let opened = super::ops::open_declared(
                app,
                state,
                &record.plugin_id,
                &window_id,
                AUTOSTART_OPENER,
                AUTOSTART_TAKES_FOCUS,
                AUTOSTART_GESTURE,
            );
            if let Err(error) = opened {
                tracing::warn!(plugin_id = %record.plugin_id, window_id = %window_id, code = %error.code, "plugin window autostart failed");
            }
        }
    }
}

#[cfg(all(test, feature = "gui"))]
#[path = "autostart_tests.rs"]
mod tests;
