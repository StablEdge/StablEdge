//! 更新安装包后台下载命令薄入口；逻辑在 [`crate::update_staging`]。
//!
//! 安装包和它的登记属于本机这次运行，不是账号数据，因此不带 `AccountScopeToken`
//! （`updates_staged_install` 的登记见 `scope-token-exemptions.json`）。
//!
//! 三条命令只许主窗口调用。窗口守卫（`plugin::window::guard` 的 `SURFACE_ONLY_COMMANDS`）
//! 先挡掉应用界面以外的窗口，这里再收到 `main`：后台下载、就绪提示和「重启并更新」
//! 本版只在主窗口做，别的对话窗口不参与。

use tauri::{AppHandle, Window};

use crate::commands::error::{CommandResult, SerializableError};
use crate::ipc::constants::windows::MAIN;
use crate::plugin::window::guard;
use crate::update_staging::{StagedUpdate, STAGING};

const CMD_DOWNLOAD: &str = "updates_background_download";
const CMD_GET: &str = "updates_staged_get";
const CMD_INSTALL: &str = "updates_staged_install";

/// 调用方不是主窗口时拒绝，错误码和窗口守卫拒绝时一致。
fn require_main(label: &str, command: &str) -> CommandResult<()> {
    if label == MAIN {
        return Ok(());
    }
    Err(guard::denied(command))
}

/// 后台下载 `expected_version` 的安装包并落盘，返回时安装包已就绪。
/// 这个版本已经就绪时直接返回；同一时刻只跑一次下载。
/// `target` 是更新通道（替换清单地址里的 `{{target}}`），由界面按真实 Windows build 算好传进来，
/// 和界面检查更新时用的是同一个；宿主不自己算，免得两边对不上。
#[tauri::command]
#[specta::specta]
pub async fn updates_background_download(
    app: AppHandle,
    window: Window,
    expected_version: String,
    target: String,
) -> CommandResult<StagedUpdate> {
    require_main(window.label(), CMD_DOWNLOAD)?;
    STAGING
        .stage(&app, &expected_version, &target)
        .await
        .map(StagedUpdate::from)
        .map_err(SerializableError::from)
}

/// 当前已就绪的安装包；没有时返回 `None`。主窗口重新加载后用它找回「已就绪」。
#[tauri::command]
#[specta::specta]
pub fn updates_staged_get(window: Window) -> CommandResult<Option<StagedUpdate>> {
    require_main(window.label(), CMD_GET)?;
    Ok(STAGING.staged().map(StagedUpdate::from))
}

/// 「重启并更新」：启动已就绪的 `version` 安装包，然后应用退出。
#[tauri::command]
#[specta::specta]
pub async fn updates_staged_install(
    app: AppHandle,
    window: Window,
    version: String,
) -> CommandResult<()> {
    require_main(window.label(), CMD_INSTALL)?;
    STAGING
        .install_staged(&app, &version)
        .await
        .map_err(SerializableError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    const COMMANDS: [&str; 3] = [CMD_DOWNLOAD, CMD_GET, CMD_INSTALL];

    #[test]
    fn main_window_may_call() {
        for command in COMMANDS {
            assert!(require_main(MAIN, command).is_ok(), "{command}");
        }
    }

    #[test]
    fn other_windows_are_denied() {
        for label in ["workspace-1-2", "plugin-window-1-2", "island", "Main", ""] {
            for command in COMMANDS {
                let error = require_main(label, command).expect_err("denied");
                assert_eq!(error.code, guard::COMMAND_DENIED_CODE, "{label} {command}");
            }
        }
    }
}
