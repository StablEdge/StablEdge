//! 更新安装包后台下载命令薄入口；逻辑在 [`crate::update_staging`]。
//!
//! 安装包和它的登记属于本机这次运行，不是账号数据，因此不带 `AccountScopeToken`
//! （`updates_staged_install` 的登记见 `scope-token-exemptions.json`）。
//!
//! 五条命令都只许主窗口调用。窗口守卫（`plugin::window::guard` 的 `SURFACE_ONLY_COMMANDS`）
//! 先挡掉应用界面以外的窗口，这里再收到 `main`：后台下载、就绪提示和「重启并更新」
//! 本版只在主窗口做，别的对话窗口不参与。
//!
//! 平台分派在 [`crate::update_staging::host`]：Linux 上检查、下载、安装都在宿主（多出的修订号参数只在
//! Linux 上用），`updates_check` / `updates_package_identity` 也只在 Linux 上有内容。

use tauri::{AppHandle, Window};

use crate::commands::error::{CommandResult, SerializableError};
use crate::ipc::constants::windows::MAIN;
use crate::plugin::window::guard;
use crate::update_staging::host::{self, HostUpdateInfo, PackageIdentity};
use crate::update_staging::StagedUpdate;

const CMD_DOWNLOAD: &str = "updates_background_download";
const CMD_GET: &str = "updates_staged_get";
const CMD_INSTALL: &str = "updates_staged_install";
const CMD_CHECK: &str = "updates_check";
const CMD_IDENTITY: &str = "updates_package_identity";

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
/// Linux 上不用 `target`（包类型由宿主自己认），`expected_revision` 是 `updates_check` 给的修订号。
#[tauri::command]
#[specta::specta]
pub async fn updates_background_download(
    app: AppHandle,
    window: Window,
    expected_version: String,
    target: String,
    expected_revision: Option<u32>,
) -> CommandResult<StagedUpdate> {
    require_main(window.label(), CMD_DOWNLOAD)?;
    host::stage_on_host(&app, &expected_version, &target, expected_revision)
        .await
        .map(StagedUpdate::from)
        .map_err(SerializableError::from)
}

/// 当前已就绪的安装包；没有时返回 `None`。主窗口重新加载后用它找回「已就绪」。
/// Linux 上给了 `revision` 时只认这个修订号的那一份。
#[tauri::command]
#[specta::specta]
pub fn updates_staged_get(
    window: Window,
    revision: Option<u32>,
) -> CommandResult<Option<StagedUpdate>> {
    require_main(window.label(), CMD_GET)?;
    Ok(host::staged_on_host(revision).map(StagedUpdate::from))
}

/// 「重启并更新」：启动已就绪的 `version` 安装包，然后应用退出。
/// Linux 上交给更新安装小程序（会弹系统授权框），装好后重启；没装上时应用照常运行。
#[tauri::command]
#[specta::specta]
pub async fn updates_staged_install(
    app: AppHandle,
    window: Window,
    version: String,
    revision: Option<u32>,
) -> CommandResult<()> {
    require_main(window.label(), CMD_INSTALL)?;
    host::install_on_host(&app, &version, revision)
        .await
        .map_err(SerializableError::from)
}

/// Linux：宿主自己查有没有新版本（清单请求带本机修订号）。没有时返回 `None`。
/// 别的平台以 `UPDATE_STAGING_PACKAGE_UNSUPPORTED` 失败：那里由界面直接用更新插件查。
#[tauri::command]
#[specta::specta]
pub async fn updates_check(
    app: AppHandle,
    window: Window,
) -> CommandResult<Option<HostUpdateInfo>> {
    require_main(window.label(), CMD_CHECK)?;
    host::check_on_host(&app)
        .await
        .map_err(SerializableError::from)
}

/// Linux：本机是哪种包装的、修订号是多少；不是 Linux 时返回 `None`。
/// 界面拿它算策略请求的通道和 `revision`。
#[tauri::command]
#[specta::specta]
pub fn updates_package_identity(window: Window) -> CommandResult<Option<PackageIdentity>> {
    require_main(window.label(), CMD_IDENTITY)?;
    Ok(host::package_identity())
}

#[cfg(test)]
mod tests {
    use super::*;

    const COMMANDS: [&str; 5] = [CMD_DOWNLOAD, CMD_GET, CMD_INSTALL, CMD_CHECK, CMD_IDENTITY];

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
