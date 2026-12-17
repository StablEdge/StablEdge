//! 全局快捷键：解析（[`accelerator`]）、注册状态机（[`manager`]）、系统线程（[`win32`]）。
//! 本文件是给会话与命令层用的异步入口，每次状态可能变化后广播 `hotkey_state`。

pub(crate) mod accelerator;
mod manager;
mod win32;

use tauri::AppHandle;

use super::constants::SUSPEND_AUTO_RESUME;
use super::notify;
use crate::commands::error::{CommandResult, SerializableError};
use crate::screenshot::codes::{
    fail, retry, SCREENSHOT_HOTKEY_CONFLICT, SCREENSHOT_HOTKEY_INVALID,
    SCREENSHOT_HOTKEY_REGISTER_FAILED,
};
use crate::screenshot::types::ScreenshotHotkeyState;
use manager::RegisterError;

fn thread_failed(reason: String) -> SerializableError {
    retry(SCREENSHOT_HOTKEY_REGISTER_FAILED, reason)
}

/// 做完一件事后把 `(快捷键, 状态)` 带出来；`changed` 为真时广播。
async fn run_and_report<F>(
    app: &AppHandle,
    job: F,
) -> CommandResult<(String, ScreenshotHotkeyState)>
where
    F: FnOnce(&mut win32::Manager) -> bool + Send + 'static,
{
    let (changed, hotkey, state) = win32::run(app, move |manager| {
        let changed = job(manager);
        (changed, manager.hotkey().to_owned(), manager.state())
    })
    .await
    .map_err(thread_failed)?;
    if changed {
        notify::hotkey_state(app, &hotkey, state);
    }
    Ok((hotkey, state))
}

/// 账号作用域就绪：按该账号存的快捷键注册（同一账号同一个键重复调用不动）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) async fn apply_account(app: &AppHandle, account: String, hotkey: String) {
    let applied = run_and_report(app, move |manager| manager.apply(&account, &hotkey)).await;
    if let Err(error) = applied {
        tracing::warn!(code = %error.code, message = %error.message, "screenshot hotkey not applied");
    }
}

/// 退出登录：注销。快捷键线程没起过就什么都不用做。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) async fn clear(app: &AppHandle) {
    if !win32::is_running() {
        return;
    }
    if let Err(error) = run_and_report(app, |manager| manager.clear()).await {
        tracing::warn!(code = %error.code, "screenshot hotkey not cleared");
    }
}

/// 当前快捷键与注册状态。
pub(crate) async fn snapshot(app: &AppHandle) -> CommandResult<(String, ScreenshotHotkeyState)> {
    run_and_report(app, |_| false).await
}

/// 改键：先注册新键，`persist` 落库成功才注销旧键；冲突 / 失败 / 落库失败时旧键不变。
pub(crate) async fn change<P>(
    app: &AppHandle,
    hotkey: String,
    persist: P,
) -> CommandResult<ScreenshotHotkeyState>
where
    P: FnOnce() -> CommandResult<()>,
{
    let prepared = win32::run(app, move |manager| manager.prepare(&hotkey))
        .await
        .map_err(thread_failed)?;
    if let Err(error) = prepared {
        return Err(match error {
            RegisterError::Conflict => {
                fail(SCREENSHOT_HOTKEY_CONFLICT, "已被其他程序占用，请换一个")
            }
            RegisterError::Invalid => fail(SCREENSHOT_HOTKEY_INVALID, "快捷键不合规则"),
            RegisterError::Failed(reason) => retry(SCREENSHOT_HOTKEY_REGISTER_FAILED, reason),
        });
    }
    if let Err(error) = persist() {
        let _ = run_and_report(app, |manager| {
            manager.rollback();
            false
        })
        .await;
        return Err(error);
    }
    let (_, state) = run_and_report(app, |manager| {
        manager.commit();
        true
    })
    .await?;
    Ok(state)
}

/// 录制改键时暂停 / 恢复。暂停后 [`SUSPEND_AUTO_RESUME`] 内没恢复就自己恢复。
pub(crate) async fn suspend(app: &AppHandle, suspended: bool) -> CommandResult<()> {
    if !suspended {
        run_and_report(app, |manager| manager.resume(None)).await?;
        return Ok(());
    }
    let generation = win32::run(app, |manager| {
        let generation = manager.suspend();
        (generation, manager.hotkey().to_owned(), manager.state())
    })
    .await
    .map_err(thread_failed)?;
    let (generation, hotkey, state) = generation;
    notify::hotkey_state(app, &hotkey, state);
    let app = app.clone();
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(SUSPEND_AUTO_RESUME).await;
        let resumed = run_and_report(&app, move |manager| manager.resume(Some(generation))).await;
        if let Ok((_, state)) = resumed {
            tracing::debug!(?state, "screenshot hotkey auto-resume checked");
        }
    });
    Ok(())
}
