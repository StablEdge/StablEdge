//! 宿主能力声明（方案 C 能力线）：这台机器上的宿主**现在**做得到哪些事。
//!
//! 三项能力各自一个枚举，序列化成 snake_case 字符串，原样下发给 sidecar
//! （`SidecarMessageRequest.host_capabilities`）和终端桥（`hello.host.runtime_caps`、
//! `host_capabilities_changed`）。sidecar 按它隐藏宿主做不到的工具。
//!
//! 判断只看「宿主实际有没有这项资源」，不看是图形版还是纯终端宿主：
//!
//! - [`ScreenCap`]：Windows 先看有没有交互图形会话（[`environment::gui_session`]），没有就直接
//!   `no_display`，**不碰 user32**（纯终端宿主把 user32 / gdi32 延迟加载，见 `build_host.rs`）；
//!   有会话再数显示器，0 块或枚举失败也算 `no_display`。macOS 在 SSH 下为 `no_display`，否则数显示器。
//!   Linux 看 `WAYLAND_DISPLAY` / `DISPLAY` 指的显示服务器连不连得上（`capabilities_linux.rs`）：
//!   连不上是 `no_display`，连得上但本版还没有 Linux 截屏实现时是 `unsupported`。
//! - [`Avail`]（`agent_browser`）：见 [`agent_browser_from`]。
//! - [`Avail`]（`browser_user_session`）：用户自己开的标签页与内嵌浏览器的登录态在不在，见
//!   [`browser_user_session_from`]（Q-262：纯终端的 Agent 浏览器跑在后台 Edge 上，两样都没有）。
//! - [`NotifyCap`]：有没有能把系统通知弹给用户看的桌面会话。Windows 同交互图形会话；macOS 不在 SSH
//!   下即可；Linux 要不在 SSH 下且有 D-Bus 会话总线（`DBUS_SESSION_BUS_ADDRESS` 或
//!   `$XDG_RUNTIME_DIR/bus`）。
//!
//! 探测会做系统调用（枚举显示器、连 socket），异步上下文里用 [`current_async`]。
//!
//! 三个枚举也派生 `Deserialize`：线上字符串是 sidecar 与终端客户端共用的词表，测试按线上形状读回核对。

use serde::{Deserialize, Serialize};

use super::environment;

/// 截屏能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScreenCap {
    /// 能截。
    Available,
    /// 没有屏幕：无交互图形会话、SSH 下、没有显示器、显示服务器连不上。
    NoDisplay,
    /// 有屏幕但系统不让截（macOS 屏幕录制权限）。本版还没有探测，保留给宿主以后报。
    NoPermission,
    /// 有屏幕，但本版宿主在这个平台上没有截屏实现。
    Unsupported,
}

/// 有 / 没有。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Avail {
    Available,
    Unavailable,
}

/// 系统通知能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotifyCap {
    /// 有能把通知弹给用户看的桌面会话。
    Available,
    /// 没有（服务会话、SSH 下、没有 D-Bus 会话总线）。
    NoSession,
}

/// 宿主能力快照。字段每次都下发（不省略），旧宿主不带这个对象或缺某个字段时由接收方按 available 处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostCapabilities {
    pub screen_capture: ScreenCap,
    pub agent_browser: Avail,
    pub desktop_notify: NotifyCap,
    /// 用户自己开的标签页（`target="user"`）与内嵌浏览器的登录态（登录共享、`login` 系列）。
    pub browser_user_session: Avail,
}

/// 探测线程起不来（阻塞线程池已关）时报的保守值：什么都做不到，sidecar 隐藏相应工具，
/// 执行层也会拒绝；下一轮重新探测。
pub const UNPROBED: HostCapabilities = HostCapabilities {
    screen_capture: ScreenCap::NoDisplay,
    agent_browser: Avail::Unavailable,
    desktop_notify: NotifyCap::NoSession,
    browser_user_session: Avail::Unavailable,
};

/// 图形版的 Agent 浏览器后端（内嵌 WebView2 / 受控 Edge）跟着主窗口走，编进来就有。
const GUI_BROWSER_BACKEND_BUILT: bool = cfg!(feature = "gui");

/// 本进程有没有能起 Agent 浏览器的后端：图形版总有；纯终端宿主走后台系统 Edge，
/// 找得到 Edge 才有（[`crate::agent_browser::backend_probe`]）。
fn agent_browser_backend() -> bool {
    GUI_BROWSER_BACKEND_BUILT || crate::agent_browser::backend_probe()
}

/// 图形版的内嵌浏览器（编辑区标签页、它的登录态）编没编进本进程：只有图形版有。纯终端宿主就算以后有了
/// 后台 Edge 后端，也没有用户标签与内嵌登录态（Q-262，B 类形态限制），所以这里不跟 [`agent_browser_backend`] 走。
const EMBEDDED_BROWSER_BUILT: bool = cfg!(feature = "gui");

/// 当前能力。会做系统调用，阻塞；异步上下文里用 [`current_async`]。
pub fn current() -> HostCapabilities {
    let agent_browser = agent_browser_from(agent_browser_backend());
    HostCapabilities {
        screen_capture: platform::screen(),
        agent_browser,
        desktop_notify: platform::notify(),
        browser_user_session: browser_user_session_from(agent_browser, EMBEDDED_BROWSER_BUILT),
    }
}

/// [`current`] 放进阻塞线程池跑；线程池不可用时回 [`UNPROBED`]。
pub async fn current_async() -> HostCapabilities {
    tokio::task::spawn_blocking(current)
        .await
        .unwrap_or(UNPROBED)
}

/// Agent 浏览器能不能用：宿主进程里有没有能起浏览器的后端。
///
/// 图形版的后端（内嵌 WebView2 标签页、受控 Edge）跟着主窗口走，图形版跑着就有窗口，不再另判显示；
/// 纯终端宿主的后台 Edge 不要显示。
pub(crate) fn agent_browser_from(backend_built: bool) -> Avail {
    if backend_built {
        Avail::Available
    } else {
        Avail::Unavailable
    }
}

/// 用户标签与内嵌登录态在不在：Agent 浏览器本身可用，且宿主真有图形版的内嵌浏览器时才算有。
pub(crate) fn browser_user_session_from(
    agent_browser: Avail,
    embedded_browser_built: bool,
) -> Avail {
    if agent_browser == Avail::Available && embedded_browser_built {
        Avail::Available
    } else {
        Avail::Unavailable
    }
}

/// 有交互会话时数显示器：会话没有就不调 `count`（Windows 上不让 user32 加载）。
#[cfg(any(windows, target_os = "macos", test))]
pub(crate) fn screen_from_monitors<E>(
    session: bool,
    count: impl FnOnce() -> Result<usize, E>,
) -> ScreenCap {
    if !session {
        return ScreenCap::NoDisplay;
    }
    match count() {
        Ok(monitors) if monitors > 0 => ScreenCap::Available,
        _ => ScreenCap::NoDisplay,
    }
}

/// Linux：显示服务器连得上时，本版有没有截屏实现决定 `available` / `unsupported`。
#[cfg(any(target_os = "linux", test))]
pub(crate) fn screen_from_display(display_reachable: bool, capture_implemented: bool) -> ScreenCap {
    match (display_reachable, capture_implemented) {
        (false, _) => ScreenCap::NoDisplay,
        (true, true) => ScreenCap::Available,
        (true, false) => ScreenCap::Unsupported,
    }
}

/// 有能弹通知的桌面会话就是 `available`。
pub(crate) fn notify_from(session: bool) -> NotifyCap {
    if session {
        NotifyCap::Available
    } else {
        NotifyCap::NoSession
    }
}

#[cfg(windows)]
mod platform {
    use super::{environment, notify_from, screen_from_monitors, NotifyCap, ScreenCap};

    pub(super) fn screen() -> ScreenCap {
        screen_from_monitors(environment::gui_session(), || {
            crate::screen_capture::monitors().map(|monitors| monitors.len())
        })
    }

    pub(super) fn notify() -> NotifyCap {
        notify_from(environment::gui_session())
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{environment, notify_from, screen_from_monitors, NotifyCap, ScreenCap};

    pub(super) fn screen() -> ScreenCap {
        screen_from_monitors(!environment::ssh(), || {
            crate::screen_capture::monitors().map(|monitors| monitors.len())
        })
    }

    pub(super) fn notify() -> NotifyCap {
        notify_from(!environment::ssh())
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::{environment, linux, notify_from, screen_from_display, NotifyCap, ScreenCap};

    /// `screen_capture` 在 Linux 上还是桩（`monitors()` 回空、`capture` 报不支持）。
    const CAPTURE_IMPLEMENTED: bool = false;

    pub(super) fn screen() -> ScreenCap {
        screen_from_display(linux::display_reachable(), CAPTURE_IMPLEMENTED)
    }

    pub(super) fn notify() -> NotifyCap {
        notify_from(!environment::ssh() && linux::session_bus_present())
    }
}

/// 其他平台（BSD 等）：宿主没有截屏与通知实现。
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod platform {
    use super::{NotifyCap, ScreenCap};

    pub(super) fn screen() -> ScreenCap {
        ScreenCap::Unsupported
    }

    pub(super) fn notify() -> NotifyCap {
        NotifyCap::NoSession
    }
}

#[cfg(any(target_os = "linux", test))]
#[path = "capabilities_linux.rs"]
pub(crate) mod linux;

#[cfg(test)]
#[path = "capabilities_tests.rs"]
mod tests;
