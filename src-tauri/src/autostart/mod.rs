//! 开机启动：设置页开关读写、`--autostart` 启动识别。
//!
//! - Windows：HKCU `Run\StablEdge`，数据 `"<exe>" --autostart`，并处理任务管理器
//!   的 StartupApproved 禁用标记（见 [`constants`]）。安装器外壳写同一项。
//! - macOS：暂未实现，状态返回 `supported=false`，前端隐藏开关。
//!
//! App 从不主动开启：只有用户在设置里打开，或安装器安装时写入。
//!
//! 两种构建都编（方案 C 支10b N22）：图形版设置页经 `commands::autostart`（仍只进图形版），纯终端宿主经
//! 终端桥 `settings.autostart.*`。[`status`] / [`set`] 按本进程的角色选那一项（[`sides::Side::current`]），
//! 两项互斥：打开一边会关掉另一边（结果里 `other_disabled`）。平台差异只在 [`platform_store`] 一处。

pub mod codes;
pub mod constants;
pub mod logic;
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

/// 本进程是否由开机启动拉起（argv 含 `--autostart`）。
pub fn launched_by_autostart() -> bool {
    let argv: Vec<String> = std::env::args().collect();
    logic::is_autostart_launch(&argv)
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
fn stores() -> Option<(Box<dyn AutostartStore>, Box<dyn AutostartStore>)> {
    let side = Side::current();
    Some((store(side)?, store(side.other())?))
}

/// 读取本进程那一项的状态；路径漂移时顺带纠正（debug 构建不纠正，避免开发态 exe 覆盖
/// 已安装正式版写入的项）；另一项只读。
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
