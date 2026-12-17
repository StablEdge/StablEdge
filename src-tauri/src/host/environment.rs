//! 运行环境判断（方案 C O1，对齐稿 v2 §9.5）：宿主要不要替用户开浏览器。
//!
//! - [`ssh`]：`SSH_CONNECTION` 或 `SSH_TTY` 非空就算在 SSH 下（浏览器开在远端，用户看不到）；
//! - [`gui_session`]：不在 SSH 下、且本平台判断是交互图形会话。Windows 的判断在
//!   `environment_windows.rs`，Linux 在 `environment_linux.rs`（`DISPLAY` / `WAYLAND_DISPLAY`），
//!   macOS 先一律 `false`。Linux 上无窗口宿主定凭据存放处也看它（`security/keyring/backend.rs`）；
//! - [`open_url_if_gui`]：只有 [`gui_session`] 为真才调 `security::open_url_str`，打不开只返回
//!   `false`，由调用方降级成显示链接（**不取消 flow**）。图形版命令仍走原来的「打不开就取消」。
//!
//! 都是平台中立的纯函数，不碰 tauri；授权地址里带 state，这里不写日志。

use std::ffi::OsString;

/// 有其中之一（非空）就算在 SSH 下。字面值与 tui `oauth::SSH_VARS` 一致。
pub const SSH_VARS: [&str; 2] = ["SSH_CONNECTION", "SSH_TTY"];

/// `hello.host.environment`：只给 tui `/status` 显示用，开不开浏览器由客户端传 `open_browser` 定。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Environment {
    pub ssh: bool,
    pub gui_session: bool,
}

/// 现在是不是在 SSH 下。
pub fn ssh() -> bool {
    ssh_from(|name| std::env::var_os(name))
}

/// 有没有能弹浏览器给用户看的图形会话（SSH 下一律没有）。
pub fn gui_session() -> bool {
    !ssh() && platform::interactive_session()
}

/// 当前环境（`hello.host.environment`）。
pub fn current() -> Environment {
    let ssh = ssh();
    Environment {
        ssh,
        gui_session: !ssh && platform::interactive_session(),
    }
}

/// 有图形会话时用系统浏览器打开 `url`；没有图形会话或打不开都返回 `false`，不报错。
pub fn open_url_if_gui(url: &str) -> bool {
    open_if(gui_session(), url, |url| {
        crate::security::open_url_str(url).map_err(|error| error.is_launch_failure())
    })
}

/// [`open_url_if_gui`] 的可测部分：`launch` 失败时只记一条不带地址的 warn。
pub(crate) fn open_if<F>(gui: bool, url: &str, launch: F) -> bool
where
    F: FnOnce(&str) -> Result<(), bool>,
{
    if !gui {
        return false;
    }
    match launch(url) {
        Ok(()) => true,
        Err(launch_failure) => {
            tracing::warn!(
                launch_failure,
                "browser not opened; falling back to the link"
            );
            false
        }
    }
}

pub(crate) fn ssh_from(get: impl Fn(&str) -> Option<OsString>) -> bool {
    SSH_VARS
        .iter()
        .any(|name| get(name).is_some_and(|value| !value.is_empty()))
}

#[cfg(windows)]
#[path = "environment_windows.rs"]
mod platform;

#[cfg(target_os = "linux")]
#[path = "environment_linux.rs"]
mod platform;

/// 图形版启动前看有没有给 GTK 指显示（`lib.rs` 的 `run_from_args`）。
#[cfg(all(target_os = "linux", feature = "gui"))]
pub(crate) use platform::gtk_display_configured;

/// macOS 等：不判断。
#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    pub fn interactive_session() -> bool {
        false
    }
}

#[cfg(test)]
#[path = "environment_tests.rs"]
mod tests;
