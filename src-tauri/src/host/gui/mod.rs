//! GUI（tauri）宿主实现：把 `AppHandle` 收在 [`HostContext`] 的三个接口后面。
//!
//! 本子模块整块在 `gui` feature 里（第 2 步）；纯终端宿主的实现在 `host::headless`。仍需原生
//! `AppHandle` 的调用点（取 WebView、把句柄传给别的模块）走 [`app_handle`]。

use super::constants::{APP_IDENTIFIER, HOST_LOG_TARGET, HOST_NOT_REGISTERED};
use super::context::{self, HostContext};
use std::sync::{Arc, OnceLock};
use tauri::AppHandle;

pub mod events;
#[cfg(any(windows, target_os = "macos"))] // mac 分支 §63
pub mod lock_gate;
pub mod paths;
pub(crate) mod startup;
pub mod state;

#[cfg(test)]
mod events_tests;
#[cfg(test)]
mod paths_tests;

/// GUI 事件实现的具体类型（供 [`super::events::emit_json`] 识别直通路径）。
pub type GuiEvents = events::GuiHostEvents<AppHandle>;

static GUI_APP: OnceLock<AppHandle> = OnceLock::new();

/// `setup` 里宿主接入的入口，顺序约束（`app_lifecycle::setup::setup_app` 照此调用）：
///
/// 1. 本函数在会话标记（`startup_steps::run_setup_prelude`）之后、setup 其余步骤之前调；
/// 2. 先 [`install`] 宿主上下文：沙箱登记、资源目录都经它取路径；`AppState` 按需取，manage 前为 `None`；
/// 3. 再拿宿主锁（[`super::lock::acquire_at_startup`]）：要读上次会话的结束原因，所以必须在会话
///    标记之后；被别的宿主拿着时弹说明框并以 75 退出（[`lock_gate::refuse`]），返回 `false`，
///    setup 不再往下走；锁不可用时照常启动；
/// 4. 沙箱启动目录登记（`security::sandbox::register_startup_dirs_from_host`）必须在本函数之后。
///
/// Windows / macOS 以外还没有宿主锁，总是返回 `true`。
pub fn attach_at_startup(app: &AppHandle) -> bool {
    install(app);
    #[cfg(any(windows, target_os = "macos"))]
    if let super::lock::AcquireOutcome::Held { holder } = super::lock::acquire_at_startup() {
        lock_gate::refuse(app, &holder);
        return false;
    }
    true
}

/// 会话标记之前调：纯终端宿主 `stabledge-host` 正拿着宿主锁时让位（说明框 + 75 退出），返回
/// `true`，setup 直接返回、不开会话（理由见 [`lock_gate`]）。Windows / macOS 以外还没有宿主锁，总是 `false`。
#[cfg(any(windows, target_os = "macos"))]
pub fn yield_to_terminal_host(app: &AppHandle) -> bool {
    if !super::lock::terminal_host_holding() {
        return false;
    }
    let holder = stabledge_storage_locator::read_host_lock_body(&super::lock::lock_path());
    lock_gate::refuse(app, &holder);
    true
}

/// Windows / macOS 以外还没有宿主锁：从不让位。
#[cfg(not(any(windows, target_os = "macos")))]
pub fn yield_to_terminal_host(_app: &AppHandle) -> bool {
    false
}

/// 在 tauri `setup` 阶段注册：记下原生句柄并装好进程级 [`HostContext`]。重复调用不覆盖。
pub fn install(app: &AppHandle) {
    let _ = GUI_APP.set(app.clone());
    let identifier = app.config().identifier.as_str();
    if !identifier_matches(identifier) {
        tracing::warn!(
            target: HOST_LOG_TARGET,
            identifier,
            expected = APP_IDENTIFIER,
            "tauri identifier differs from host APP_IDENTIFIER"
        );
    }
    let context = HostContext::new(
        Arc::new(GuiEvents::new(app.clone())),
        Arc::new(paths::GuiHostPaths::new(app.clone())),
        Arc::new(state::GuiState::new(app.clone())),
    );
    let _ = context::install(context);
}

/// tauri 配置里的标识是否与 [`APP_IDENTIFIER`] 一致。
pub fn identifier_matches(identifier: &str) -> bool {
    identifier == APP_IDENTIFIER
}

/// 原生句柄；未注册时返回与改造前相同的报错。只留给还没拆的 GUI 专属调用点。
pub fn app_handle() -> Result<AppHandle, String> {
    GUI_APP
        .get()
        .cloned()
        .ok_or_else(|| HOST_NOT_REGISTERED.to_string())
}
