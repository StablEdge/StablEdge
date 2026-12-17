//! 宿主发起的批量关闭（方案 §8）。
//!
//! - 停用 / 卸载 / 升级 / 权限变更：各处 `revoke_plugin` 之前 [`close_for_plugin`]；
//! - 退出登录 / 切身份 / 账号作用域切换：与 `close_secondary_workspace_windows` 同时机 [`close_all`]；
//! - 进岛 / 主窗口隐藏到托盘：保留（插件窗口独立于主窗口）。
//!
//! 用 `destroy()` 直接销毁，不依赖壳页配合；`Destroyed` 事件里统一清登记、废 token、发广播。

#[cfg(feature = "gui")]
use tauri::Manager;

use super::types::PluginWindowCloseReason;
use super::WindowEntry;

/// 纯终端宿主没有原生窗口（登记表也不会有条目）：只清登记。
#[cfg(not(feature = "gui"))]
fn destroy_marked(labels: Vec<String>, _reason: PluginWindowCloseReason) -> usize {
    for label in labels {
        super::remove(&label);
    }
    0
}

#[cfg(feature = "gui")]
fn destroy_marked(labels: Vec<String>, reason: PluginWindowCloseReason) -> usize {
    let Some(app) = super::app_handle() else {
        return 0;
    };
    let mut closed = 0usize;
    for label in labels {
        match app.get_window(&label) {
            Some(window) => match window.destroy() {
                Ok(()) => closed += 1,
                Err(error) => tracing::warn!(%error, ?reason, "destroy plugin window failed"),
            },
            // 原生窗口已不在（建窗失败的残留）：直接清登记。
            None => {
                super::remove(&label);
            }
        }
    }
    closed
}

/// 关闭某插件的全部窗口（reason = `disabled`）。
pub(crate) fn close_for_plugin(plugin_id: &str) {
    let labels = super::mark_closing(
        |entry: &WindowEntry| entry.plugin_id == plugin_id,
        PluginWindowCloseReason::Disabled,
    );
    if labels.is_empty() {
        return;
    }
    let closed = destroy_marked(labels, PluginWindowCloseReason::Disabled);
    tracing::info!(
        plugin_id,
        closed,
        "plugin windows closed for plugin lifecycle"
    );
}

/// 关闭全部插件窗口（登出 / 切身份 / 作用域切换，reason = `logout`）。
pub(crate) fn close_all(reason: PluginWindowCloseReason) {
    let labels = super::mark_closing(|_| true, reason);
    if labels.is_empty() {
        return;
    }
    let closed = destroy_marked(labels, reason);
    tracing::info!(closed, ?reason, "all plugin windows closed");
}
