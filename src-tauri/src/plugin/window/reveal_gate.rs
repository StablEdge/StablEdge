//! 壳页窗口的「就绪后显示」：建窗时隐藏并登记待显示，壳页内容就绪后经
//! `plugin_window_reveal` 显示自己；壳页迟迟不报就绪时宿主超时兜底强制显示，
//! 防止窗口永远不出来。窗口关闭 / 销毁后登记被清掉，迟到的计时器不再碰窗口。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager};

use super::codes;
use crate::commands::error::SerializableError;
use crate::ipc::constants::windows::is_plugin_window;

/// 壳页一直没报就绪时宿主强制显示的超时（前端自己的兜底更短，见 `PLUGIN_WINDOW_READY_TIMEOUT_MS`）。
pub(crate) const REVEAL_FALLBACK: Duration = Duration::from_millis(2000);

/// label → 显示时是否抢焦点（建窗时记录：随启动打开的窗口不抢）。
static PENDING: LazyLock<Mutex<HashMap<String, bool>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn pending() -> MutexGuard<'static, HashMap<String, bool>> {
    PENDING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn mark_pending(label: &str, focus: bool) {
    pending().insert(label.to_string(), focus);
}

/// 取走待显示登记；只有第一次取到，之后返回 `None`（显示幂等）。
fn take(label: &str) -> Option<bool> {
    pending().remove(label)
}

/// 窗口销毁时清登记，迟到的兜底计时器随之失效。
pub(super) fn forget(label: &str) {
    pending().remove(label);
}

/// 建窗成功后登记并启动兜底计时器。
pub(super) fn schedule(app: &AppHandle, label: &str, focus: bool) {
    mark_pending(label, focus);
    let app = app.clone();
    let label = label.to_string();
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(REVEAL_FALLBACK).await;
        if let Some(focus) = take(&label) {
            tracing::warn!(
                fallback_ms = REVEAL_FALLBACK.as_millis() as u64,
                "plugin window shell not ready; revealing after fallback timeout"
            );
            show(&app, &label, focus);
        }
    });
}

fn require_plugin_window(caller_label: &str) -> Result<(), SerializableError> {
    if is_plugin_window(caller_label) {
        Ok(())
    } else {
        Err(codes::permission_denied("caller is not a plugin window"))
    }
}

/// `plugin_window_reveal`：只显示调用方自己的窗口；已显示（或已被兜底显示）时什么也不做。
pub(crate) fn reveal(app: &AppHandle, caller_label: &str) -> Result<(), SerializableError> {
    require_plugin_window(caller_label)?;
    super::get(caller_label).ok_or_else(codes::not_found)?;
    if let Some(focus) = take(caller_label) {
        show(app, caller_label, focus);
    }
    Ok(())
}

fn show(app: &AppHandle, label: &str, focus: bool) {
    let Some(entry) = super::get(label) else {
        return;
    };
    if entry.closing.is_some() {
        return;
    }
    let Some(window) = app.get_window(label) else {
        return;
    };
    if let Err(error) = window.show() {
        tracing::warn!(%error, "plugin window show failed");
        return;
    }
    if focus {
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveal_is_taken_once_and_keeps_the_focus_flag() {
        let label = "plugin-window-reveal-test-1";
        mark_pending(label, false);
        assert_eq!(take(label), Some(false));
        assert_eq!(take(label), None);
    }

    #[test]
    fn forgotten_windows_are_never_revealed_by_the_fallback() {
        let label = "plugin-window-reveal-test-2";
        mark_pending(label, true);
        forget(label);
        assert_eq!(take(label), None);
    }

    #[test]
    fn only_plugin_windows_may_reveal_themselves() {
        assert!(require_plugin_window("plugin-window-1-1").is_ok());
        assert!(require_plugin_window("main").is_err());
        assert!(require_plugin_window("workspace-1-1").is_err());
        assert!(require_plugin_window("plugin-web-1-1").is_err());
    }

    #[test]
    fn fallback_timeout_is_within_the_agreed_range() {
        assert!(REVEAL_FALLBACK >= Duration::from_millis(1500));
        assert!(REVEAL_FALLBACK <= Duration::from_millis(2000));
    }
}
