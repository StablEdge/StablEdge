//! Windows：是不是交互会话（本机控制台或远程桌面登录的用户会话）。
//!
//! 看 `SESSIONNAME`：登录时由系统写进用户环境，本机是 `Console`、远程桌面是 `RDP-Tcp#N`，
//! 从资源管理器、开始菜单、终端里起的进程都继承它。服务（会话 0）和计划任务的非交互进程没有这一项，
//! Windows 自带的 OpenSSH 会话也不设（SSH 另由 `SSH_CONNECTION` 判断）。
//! 不调 `ProcessIdToSessionId`：要给 windows-sys 加 `Win32_System_RemoteDesktop` 特性，本线不动依赖。

/// 服务所在会话的名字（个别环境会显式写出来）。
const SERVICES_SESSION: &str = "Services";

pub fn interactive_session() -> bool {
    session_is_interactive(std::env::var("SESSIONNAME").ok().as_deref())
}

/// [`interactive_session`] 的可测部分。
pub(crate) fn session_is_interactive(session_name: Option<&str>) -> bool {
    session_name
        .map(str::trim)
        .is_some_and(|name| !name.is_empty() && !name.eq_ignore_ascii_case(SERVICES_SESSION))
}
