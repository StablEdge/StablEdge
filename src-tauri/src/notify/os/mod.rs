//! 系统通知（纯终端宿主）：有桌面会话才弹（`host::capabilities` 的 `desktop_notify`）。
//!
//! - Windows：`win`（toast，主进程里发）+ `aumid`（HKCU 登记）+ `shortcut`（登记失败时的开始菜单快捷方式）；
//! - Linux：`linux`（D-Bus `org.freedesktop.Notifications`）；
//! - 其他平台（macOS 等）：不弹，只走终端桥。

#[cfg(target_os = "windows")]
mod aumid;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "windows")]
mod shortcut;
#[cfg(target_os = "windows")]
mod win;

#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "windows")]
use win as platform;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use super::request::{DesktopNotifyTarget, NotifyRequest};
use super::LOG_TARGET;
use crate::host::capabilities::{self, NotifyCap};

/// 没有桌面会话：通知只走终端桥。只进日志，不给用户看（error-codes §75）。
pub(crate) const NOTIFY_NO_SESSION: &str = "NOTIFY_NO_SESSION";

/// 会话能力只探一次：同一个进程的会话不会中途出现或消失。
static SESSION: OnceLock<bool> = OnceLock::new();
/// `NOTIFY_NO_SESSION` 只记一次，免得每条通知刷一行。
static NO_SESSION_LOGGED: AtomicBool = AtomicBool::new(false);

/// 有没有能弹通知的桌面会话。
fn session_available() -> bool {
    *SESSION.get_or_init(|| capabilities::current().desktop_notify == NotifyCap::Available)
}

/// 没有会话时记一次 [`NOTIFY_NO_SESSION`]；返回有没有会话。
fn gate() -> bool {
    if session_available() {
        return true;
    }
    if !NO_SESSION_LOGGED.swap(true, Ordering::Relaxed) {
        tracing::info!(target: LOG_TARGET, code = NOTIFY_NO_SESSION, "no desktop session; notifications go to the terminal bridge only");
    }
    false
}

/// 启动时调：有会话就在后台先把系统侧准备好（Windows 登记 AUMID），第一条通知不用等。
pub(crate) fn prepare() {
    crate::runtime::spawn_blocking(|| {
        if gate() {
            platform_prepare();
        }
    });
}

/// 弹一条；返回系统有没有接下。
pub(crate) fn show(request: &NotifyRequest) -> bool {
    gate() && platform_show(request)
}

/// 按 tag 撤回；返回有没有撤回一条。
pub(crate) fn retract(tag: &str, target: Option<&DesktopNotifyTarget>) -> bool {
    gate() && platform_retract(tag, target)
}

/// 删掉系统侧的登记（`stabledge-host --unregister`）；不探会话，没有登记也算成功。
pub(crate) fn unregister() -> Result<(), String> {
    platform_unregister()
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn platform_prepare() {
    platform::prepare();
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn platform_show(request: &NotifyRequest) -> bool {
    platform::show(request)
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn platform_retract(tag: &str, target: Option<&DesktopNotifyTarget>) -> bool {
    platform::retract(tag, target)
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn platform_unregister() -> Result<(), String> {
    platform::unregister()
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn platform_prepare() {}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn platform_show(_request: &NotifyRequest) -> bool {
    false
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn platform_retract(_tag: &str, _target: Option<&DesktopNotifyTarget>) -> bool {
    false
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn platform_unregister() -> Result<(), String> {
    Ok(())
}
