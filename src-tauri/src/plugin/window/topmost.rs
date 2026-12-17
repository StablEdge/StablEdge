//! 宿主安全弹窗期间让出置顶（「宿主的安全弹窗永远在最上层」）。
//!
//! 主窗口打开安全弹窗时 `acquire` 取得一个租约：全部插件窗口暂时取消置顶，主窗口提到前台。
//! 多个弹窗叠加时按租约计数，全部 `release` 后才恢复，且只恢复「仍存在、仍获准置顶」的窗口。
//!
//! 兜底：主窗口页面重载或销毁时 [`reset`] 清零；单个租约最长 [`LEASE_TTL`]，前端卡死不会
//! 让插件窗口永远失去置顶。

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager};

use crate::ipc::constants::windows::MAIN;
use crate::plugin::registry_permissions::PERMISSION_UI_WINDOW_ALWAYS_ON_TOP;
use crate::state::AppState;

/// 单个租约的最长时长：超时自动释放。
pub(crate) const LEASE_TTL: Duration = Duration::from_secs(10 * 60);

static LEASES: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

fn leases() -> MutexGuard<'static, HashSet<String>> {
    LEASES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 是否正在让出置顶：新打开的窗口此时也不置顶。
pub(crate) fn yielding() -> bool {
    !leases().is_empty()
}

fn add_lease() -> String {
    let lease = uuid::Uuid::new_v4().simple().to_string();
    leases().insert(lease.clone());
    lease
}

/// 移除租约，返回 `(是否确有此租约, 是否已无租约需要恢复)`。
fn remove_lease(lease: &str) -> (bool, bool) {
    let mut guard = leases();
    let removed = guard.remove(lease);
    (removed, removed && guard.is_empty())
}

/// 主窗口打开安全弹窗：取得租约，插件窗口取消置顶，主窗口到前台。
pub(crate) fn acquire(app: &AppHandle) -> String {
    let lease = add_lease();
    apply_topmost(app, false);
    if let Some(main) = app.get_window(MAIN) {
        crate::commands::window_workspace::reveal(&main);
    }
    let app_for_timer = app.clone();
    let expiring = lease.clone();
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(LEASE_TTL).await;
        if release(&app_for_timer, &expiring) {
            tracing::warn!("plugin window topmost lease expired without release");
        }
    });
    lease
}

/// 释放租约；最后一个释放时恢复置顶。返回该租约是否仍有效。
pub(crate) fn release(app: &AppHandle, lease: &str) -> bool {
    let (removed, restore) = remove_lease(lease);
    if restore {
        apply_topmost(app, true);
    }
    removed
}

/// 主窗口重载 / 销毁：全部租约作废并恢复置顶。
pub(crate) fn reset(app: &AppHandle) {
    let had_leases = {
        let mut guard = leases();
        let had = !guard.is_empty();
        guard.clear();
        had
    };
    if had_leases {
        tracing::info!("plugin window topmost leases reset with main window reload");
        apply_topmost(app, true);
    }
}

/// 按授权设置置顶。恢复时重新核对 `ui.window.always_on_top`，期间撤销的不再置顶。
fn apply_topmost(app: &AppHandle, restore: bool) {
    let state = app.try_state::<AppState>();
    for entry in super::snapshot() {
        if !entry.spec.always_on_top || entry.closing.is_some() {
            continue;
        }
        let Some(window) = app.get_window(&entry.label) else {
            continue;
        };
        let on_top = restore
            && state.as_ref().is_some_and(|state| {
                state
                    .plugin_manager
                    .registry()
                    .workspace_permission_granted(
                        &entry.plugin_id,
                        &entry.workspace_id,
                        PERMISSION_UI_WINDOW_ALWAYS_ON_TOP,
                    )
                    .unwrap_or(false)
            });
        if let Err(error) = window.set_always_on_top(on_top) {
            tracing::warn!(%error, "plugin window topmost update failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topmost_returns_only_after_the_last_lease() {
        let first = add_lease();
        let second = add_lease();
        assert!(yielding());
        assert_eq!(remove_lease(&first), (true, false));
        assert_eq!(remove_lease(&first), (false, false));
        assert_eq!(remove_lease(&second), (true, true));
        assert!(!yielding());
        assert_eq!(remove_lease("forged"), (false, false));
    }
}
