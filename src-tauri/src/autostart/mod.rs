//! 开机启动：设置页开关读写、`--autostart` 启动识别。
//!
//! - Windows：HKCU `Run\StablEdge`，数据 `"<exe>" --autostart`，并处理任务管理器
//!   的 StartupApproved 禁用标记（见 [`constants`]）。安装器外壳写同一项。
//! - macOS：安装包里的 .app 用 `SMAppService.mainAppService` 登记登录项（见 [`login_item`]，
//!   保护清单 §48），按启动 Apple 事件识别「由登录项拉起」；旧版写的用户级 LaunchAgent
//!   `~/Library/LaunchAgents/<bundle id>.autostart.plist` 自动迁移后删除。开发态裸二进制
//!   仍用 LaunchAgent，`ProgramArguments` 为 `[<exe>, --autostart]`（见 [`launch_agent`]）。
//! - 其它平台：暂未实现，状态返回 `supported=false`，前端隐藏开关。
//!
//! App 从不主动开启：只有用户在设置里打开，或安装器安装时写入。
//!
//! 两种构建都编（方案 C 支10b N22）：图形版设置页经 `commands::autostart`（仍只进图形版），纯终端宿主经
//! 终端桥 `settings.autostart.*`。[`status`] / [`set`] 按本进程的角色选那一项（[`sides::Side::current`]），
//! 两项互斥：打开一边会关掉另一边（结果里 `other_disabled`）。平台差异只在 [`platform_store`] 一处。

pub mod codes;
pub mod constants;
#[cfg(target_os = "macos")]
mod launch_agent;
pub mod logic;
#[cfg(target_os = "macos")]
mod login_item;
#[cfg(windows)]
mod registry;
pub mod sides;

#[cfg(test)]
mod tests;

use serde::Serialize;
use specta::Type;

use crate::commands::error::SerializableError;
use crate::settings_core::{notify, SettingsInitiator};
use crate::tui_bridge::protocol_settings_write::sections;
use logic::AutostartStore;
use sides::Side;

/// 不支持的平台上 `set` 的说明（错误码 `AUTOSTART_UNSUPPORTED`）。
const UNSUPPORTED_MESSAGE: &str = "autostart is not supported on this platform yet";

/// 开机启动状态。`supported=false` 时 `enabled` 恒为 `false`，前端不展示开关。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AutostartStatus {
    pub supported: bool,
    pub enabled: bool,
    /// 另一个宿主（图形版 / 纯终端宿主）的自启项现在开着（只读，不纠正）。
    pub other_enabled: bool,
    /// 这次打开顺带关掉了另一个宿主的自启项（只有 [`set`] 的结果可能为 `true`）。
    pub other_disabled: bool,
}

impl AutostartStatus {
    const UNSUPPORTED: Self = Self {
        supported: false,
        enabled: false,
        other_enabled: false,
        other_disabled: false,
    };
}

/// 本进程是否由开机启动拉起（argv 含 `--autostart`；macOS 另认登录项拉起的启动事件，
/// 只在 `setup` 钩子里调用才准，见 [`login_item::launched_as_login_item`]）。
pub fn launched_by_autostart() -> bool {
    let argv: Vec<String> = std::env::args().collect();
    if logic::is_autostart_launch(&argv) {
        return true;
    }
    #[cfg(target_os = "macos")]
    if login_item::launched_as_login_item() {
        return true;
    }
    false
}

/// 纯终端宿主（控制台子系统）由开机自启拉起时脱离控制台：不然每次开机都弹一个空的控制台窗口
/// （Windows 11 默认终端是 Windows Terminal 时是一个页签）。手动启动不调，控制台留着看日志、Ctrl+C 停。
/// 脱离后把三个标准句柄置空：Rust 的 stdio 遇到空句柄按写成功处理（`println!` 不会 panic），
/// 日志照常进文件。之后起的子进程本来就要求隐藏窗口（`CREATE_NO_WINDOW`，静态门禁查）。
/// 其它平台无事可做。
pub fn detach_console_if_autostarted() {
    if launched_by_autostart() {
        detach_console();
    }
}

#[cfg(windows)]
fn detach_console() {
    use windows_sys::Win32::System::Console::{
        FreeConsole, SetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    // SAFETY: 都是不带指针参数的 Win32 调用；没有控制台时 FreeConsole 返回 0，置空句柄只影响本进程。
    unsafe {
        FreeConsole();
        for id in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            SetStdHandle(id, std::ptr::null_mut());
        }
    }
}

#[cfg(not(windows))]
fn detach_console() {}

fn current_exe(code: &str) -> Result<std::path::PathBuf, SerializableError> {
    std::env::current_exe().map_err(|e| SerializableError::internal(code, e))
}

/// 某个值名的存取后端；本平台不支持开机启动时为 `None`。
#[cfg(windows)]
fn platform_store(value_name: String) -> Option<Box<dyn AutostartStore>> {
    Some(Box::new(registry::RegistryStore::new(value_name)))
}

#[cfg(not(windows))]
fn platform_store(_value_name: String) -> Option<Box<dyn AutostartStore>> {
    None
}

fn store(side: Side) -> Option<Box<dyn AutostartStore>> {
    platform_store(side.value_name())
}

/// 本进程那一项与另一项；不支持的平台为 `None`。
#[cfg(not(target_os = "macos"))]
fn stores() -> Option<(Box<dyn AutostartStore>, Box<dyn AutostartStore>)> {
    let side = Side::current();
    Some((store(side)?, store(side.other())?))
}

/// 读取本进程那一项的状态；路径漂移时顺带纠正（debug 构建不纠正，避免开发态 exe 覆盖
/// 已安装正式版写入的项）；另一项只读。macOS 见下方同名实现。
#[cfg(not(target_os = "macos"))]
pub fn status() -> Result<AutostartStatus, SerializableError> {
    let Some((own, other)) = stores() else {
        return Ok(AutostartStatus::UNSUPPORTED);
    };
    let exe = current_exe(codes::AUTOSTART_READ_FAILED)?;
    let correct_stale = !cfg!(debug_assertions);
    let read_failed =
        |e: std::io::Error| SerializableError::internal(codes::AUTOSTART_READ_FAILED, e);
    let enabled = logic::query(&*own, &exe, correct_stale).map_err(read_failed)?;
    let other_enabled = sides::is_enabled(&*other).map_err(read_failed)?;
    Ok(AutostartStatus {
        supported: true,
        enabled,
        other_enabled,
        other_disabled: false,
    })
}

/// 开启 / 关闭本进程那一项，返回写入后的状态；开启时顺带关掉另一项（`other_disabled`）。
/// 写成后发 `settings_changed{section: "autostart"}`（[`changed_fields`]），图形版命令与终端桥都走这里。
#[cfg(not(target_os = "macos"))]
pub fn set(
    enabled: bool,
    initiator: SettingsInitiator,
) -> Result<AutostartStatus, SerializableError> {
    let Some((own, other)) = stores() else {
        return Err(SerializableError::new(
            codes::AUTOSTART_UNSUPPORTED,
            UNSUPPORTED_MESSAGE,
        ));
    };
    let exe = current_exe(codes::AUTOSTART_WRITE_FAILED)?;
    let other_disabled = sides::apply_exclusive(&*own, &*other, &exe, enabled)
        .map_err(|e| SerializableError::internal(codes::AUTOSTART_WRITE_FAILED, e))?;
    notify::changed_in_host(
        sections::AUTOSTART,
        &changed_fields(other_disabled),
        initiator,
    );
    Ok(AutostartStatus {
        other_disabled,
        ..status()?
    })
}

// ---- macOS（mac 分支专属，保护清单 §48）----
// 只管图形版那一项：登录项（SMAppService）或旧式 LaunchAgent。纯终端宿主在 mac 上暂不支持开机启动，
// 所以没有「另一项」：`other_enabled` / `other_disabled` 恒为 false。

/// macOS：安装包里的 .app（有 bundle、不在 Gatekeeper 随机路径里、SMAppService 可用）
/// 才用新接口；其余（开发态裸二进制、macOS 12）仍用旧式 LaunchAgent。
#[cfg(target_os = "macos")]
fn use_login_item() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    exe.to_string_lossy().contains(".app/Contents/MacOS/")
        && !launch_agent::is_translocated(&exe)
        && login_item::available()
}

/// 旧式 LaunchAgent 的 plist 是否还在。
#[cfg(target_os = "macos")]
fn legacy_plist_exists() -> bool {
    launch_agent::LaunchAgent::for_current_app()
        .map(|agent| agent.plist_path().exists())
        .unwrap_or(false)
}

/// 删掉旧式 LaunchAgent 的 plist（不存在视为成功）。
#[cfg(target_os = "macos")]
fn remove_legacy_plist() -> std::io::Result<()> {
    launch_agent::LaunchAgent::for_current_app()?.apply(false)
}

/// macOS 启动时调用（后台线程）：旧版开的开机启动迁到新接口，成功后删旧 plist。
/// debug 构建不迁移，避免开发态改动已安装版本的登录项。
#[cfg(target_os = "macos")]
pub fn migrate_legacy_login_item() {
    if cfg!(debug_assertions) || !use_login_item() || !legacy_plist_exists() {
        return;
    }
    let before = login_item::status();
    let after = if before == login_item::LoginItemStatus::Enabled {
        Ok(before)
    } else {
        login_item::register()
    };
    match after {
        Ok(login_item::LoginItemStatus::Enabled) => match remove_legacy_plist() {
            Ok(()) => tracing::info!("autostart: migrated LaunchAgent to SMAppService login item"),
            Err(error) => {
                tracing::warn!(%error, "autostart: login item registered but legacy plist not removed")
            }
        },
        // 用户在系统设置里关过这个登录项：尊重用户，保留旧 plist 不动，下次再试。
        Ok(status) => tracing::info!(
            ?status,
            "autostart: login item not enabled; keep legacy LaunchAgent"
        ),
        Err(error) => {
            tracing::warn!(%error, "autostart: login item register failed; keep legacy LaunchAgent")
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn migrate_legacy_login_item() {}

/// macOS：读取开机启动状态。新接口：登录项已启用，或旧 plist 还在（迁移失败时）即为开启。
/// 旧式：plist 存在即开启，路径漂移时顺带纠正（debug 构建不纠正，理由同 Windows）。
#[cfg(target_os = "macos")]
pub fn status() -> Result<AutostartStatus, SerializableError> {
    if Side::current() != Side::Gui {
        return Ok(AutostartStatus::UNSUPPORTED);
    }
    let enabled = if use_login_item() {
        login_item::status() == login_item::LoginItemStatus::Enabled || legacy_plist_exists()
    } else {
        let agent = launch_agent::LaunchAgent::for_current_app()
            .map_err(|e| SerializableError::internal(codes::AUTOSTART_READ_FAILED, e))?;
        agent
            .query(!cfg!(debug_assertions))
            .map_err(|e| SerializableError::internal(codes::AUTOSTART_READ_FAILED, e))?
    };
    Ok(AutostartStatus {
        supported: true,
        enabled,
        other_enabled: false,
        other_disabled: false,
    })
}

/// macOS：开启 / 关闭开机启动，返回写入后的状态；写成后同样发 `settings_changed`。
/// 新接口开启：登记登录项，成功后删旧 plist；用户在系统设置里关过（需重新允许）时打开
/// 登录项页面让用户自己打开。关闭：注销登录项并删旧 plist。
#[cfg(target_os = "macos")]
pub fn set(
    enabled: bool,
    initiator: SettingsInitiator,
) -> Result<AutostartStatus, SerializableError> {
    if Side::current() != Side::Gui {
        return Err(SerializableError::new(
            codes::AUTOSTART_UNSUPPORTED,
            UNSUPPORTED_MESSAGE,
        ));
    }
    let write_err = |e: String| SerializableError::internal(codes::AUTOSTART_WRITE_FAILED, e);
    let io_err = |e: std::io::Error| SerializableError::internal(codes::AUTOSTART_WRITE_FAILED, e);
    if use_login_item() {
        if enabled {
            match login_item::register().map_err(write_err)? {
                login_item::LoginItemStatus::Enabled => remove_legacy_plist().map_err(io_err)?,
                login_item::LoginItemStatus::RequiresApproval => login_item::open_login_items(),
                _ => {}
            }
        } else {
            login_item::unregister().map_err(write_err)?;
            remove_legacy_plist().map_err(io_err)?;
        }
    } else {
        launch_agent::LaunchAgent::for_current_app()
            .and_then(|agent| agent.apply(enabled))
            .map_err(io_err)?;
    }
    notify::changed_in_host(sections::AUTOSTART, &changed_fields(false), initiator);
    status()
}

/// `settings_changed` 的字段名（纯函数）：本项总报，顺带关掉了另一项时再报另一项。
pub fn changed_fields(other_disabled: bool) -> Vec<&'static str> {
    let mut fields = vec![constants::CHANGED_FIELD_ENABLED];
    if other_disabled {
        fields.push(constants::CHANGED_FIELD_OTHER_ENABLED);
    }
    fields
}

/// `stabledge-host --unregister`：删掉纯终端宿主的自启项（便携 / zip 形态的手动清理；安装包卸载由
/// NSIS 的 `StablEdgeRemoveTerminalHostAutostart` 宏删同一项）。返回进程退出码；不支持的平台无事可做。
pub fn unregister_terminal_host() -> i32 {
    let Some(store) = store(Side::TerminalHost) else {
        return sides::UNREGISTER_OK;
    };
    match sides::remove(&*store) {
        Ok(()) => sides::UNREGISTER_OK,
        Err(error) => {
            tracing::warn!(%error, "autostart: failed to remove terminal host Run entry");
            sides::UNREGISTER_FAILED
        }
    }
}
