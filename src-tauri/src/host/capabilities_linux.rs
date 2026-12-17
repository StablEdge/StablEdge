//! Linux：显示服务器连不连得上、有没有 D-Bus 会话总线（[`super::current`] 用）。
//!
//! 只看环境变量指向的 socket **能不能连上**，不只看变量在不在：SSH 进来、`tmux` 留下的旧
//! `DISPLAY`、合成器已退出的 `WAYLAND_DISPLAY` 都会留着变量，但没有可用的显示。
//!
//! - Wayland：`WAYLAND_DISPLAY` 是绝对路径就连它，否则连 `$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY`；
//! - X11：`DISPLAY` 形如 `[host]:n[.screen]`；没有 host（或 host 为 `unix`）连本机
//!   `/tmp/.X11-unix/Xn`，有 host（SSH X 转发的 `localhost:10` 等）按 TCP 连 `6000 + n`，限时
//!   [`TCP_PROBE_TIMEOUT`]；
//! - 会话总线：`DBUS_SESSION_BUS_ADDRESS` 非空，或 `$XDG_RUNTIME_DIR/bus` 存在。
//!
//! 解析部分是纯函数，各平台的单测都编；真正去连的部分只在 Linux 上编。

use std::path::{Path, PathBuf};

#[cfg(target_os = "linux")]
const WAYLAND_DISPLAY_VAR: &str = "WAYLAND_DISPLAY";
#[cfg(target_os = "linux")]
const X_DISPLAY_VAR: &str = "DISPLAY";
#[cfg(target_os = "linux")]
const RUNTIME_DIR_VAR: &str = "XDG_RUNTIME_DIR";
#[cfg(target_os = "linux")]
const SESSION_BUS_VAR: &str = "DBUS_SESSION_BUS_ADDRESS";
/// `$XDG_RUNTIME_DIR` 下会话总线 socket 的文件名（systemd 用户会话的约定）。
#[cfg(target_os = "linux")]
const SESSION_BUS_SOCKET: &str = "bus";
/// 连远端 X 显示（TCP）最多等多久；本机 socket 连接不阻塞，不用超时。
#[cfg(target_os = "linux")]
const TCP_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(300);

/// 本机 X 服务器的 socket 目录。
pub(crate) const X11_SOCKET_DIR: &str = "/tmp/.X11-unix";
/// 本机 X socket 文件名前缀：显示号 `n` 对应 `Xn`。
const X11_SOCKET_PREFIX: &str = "X";
/// X11 的 TCP 端口从 6000 起，显示号 `n` 用 `6000 + n`。
pub(crate) const X11_TCP_BASE_PORT: u16 = 6000;
/// `DISPLAY` 里 host 写成 `unix` 也指本机 socket。
const X11_LOCAL_HOST: &str = "unix";
const DISPLAY_NUMBER_SEPARATOR: char = ':';
const SCREEN_NUMBER_SEPARATOR: char = '.';

/// 要去连的显示服务器地址。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DisplayTarget {
    Socket(PathBuf),
    Tcp { host: String, port: u16 },
}

/// `WAYLAND_DISPLAY` → socket 路径；空值，或相对名而没有 `$XDG_RUNTIME_DIR` 时为 `None`。
pub(crate) fn wayland_target(display: &str, runtime_dir: Option<&Path>) -> Option<DisplayTarget> {
    let display = display.trim();
    if display.is_empty() {
        return None;
    }
    let path = Path::new(display);
    if path.is_absolute() {
        return Some(DisplayTarget::Socket(path.to_path_buf()));
    }
    runtime_dir.map(|dir| DisplayTarget::Socket(dir.join(display)))
}

/// `DISPLAY` → 本机 socket 或 TCP 地址；格式不对（没有 `:`、显示号不是数字）为 `None`。
pub(crate) fn x11_target(display: &str) -> Option<DisplayTarget> {
    let (host, rest) = display.trim().rsplit_once(DISPLAY_NUMBER_SEPARATOR)?;
    let number = rest.split(SCREEN_NUMBER_SEPARATOR).next()?;
    let number: u16 = number.parse().ok()?;
    if host.is_empty() || host == X11_LOCAL_HOST {
        let socket = format!("{X11_SOCKET_PREFIX}{number}");
        return Some(DisplayTarget::Socket(
            Path::new(X11_SOCKET_DIR).join(socket),
        ));
    }
    let port = X11_TCP_BASE_PORT.checked_add(number)?;
    Some(DisplayTarget::Tcp {
        host: host.to_owned(),
        port,
    })
}

/// 有没有会话总线：地址变量非空就算有，否则看 `runtime_bus_exists`（只在需要时才查文件）。
pub(crate) fn session_bus_from(
    address: Option<&str>,
    runtime_bus_exists: impl FnOnce() -> bool,
) -> bool {
    address.is_some_and(|value| !value.trim().is_empty()) || runtime_bus_exists()
}

/// `WAYLAND_DISPLAY` / `DISPLAY` 指的显示服务器有一个连得上。
#[cfg(target_os = "linux")]
pub(crate) fn display_reachable() -> bool {
    let runtime_dir = std::env::var_os(RUNTIME_DIR_VAR).map(PathBuf::from);
    let wayland = std::env::var(WAYLAND_DISPLAY_VAR)
        .ok()
        .and_then(|display| wayland_target(&display, runtime_dir.as_deref()));
    let x11 = std::env::var(X_DISPLAY_VAR)
        .ok()
        .and_then(|display| x11_target(&display));
    wayland
        .into_iter()
        .chain(x11)
        .any(|target| connects(&target))
}

/// 有没有 D-Bus 会话总线。
#[cfg(target_os = "linux")]
pub(crate) fn session_bus_present() -> bool {
    let address = std::env::var(SESSION_BUS_VAR).ok();
    session_bus_from(address.as_deref(), || {
        std::env::var_os(RUNTIME_DIR_VAR)
            .map(PathBuf::from)
            .is_some_and(|dir| dir.join(SESSION_BUS_SOCKET).exists())
    })
}

/// 连一下就断开，只看连不连得上。
#[cfg(target_os = "linux")]
fn connects(target: &DisplayTarget) -> bool {
    use std::net::{TcpStream, ToSocketAddrs};
    use std::os::unix::net::UnixStream;

    match target {
        DisplayTarget::Socket(path) => UnixStream::connect(path).is_ok(),
        DisplayTarget::Tcp { host, port } => (host.as_str(), *port)
            .to_socket_addrs()
            .map(|mut addrs| {
                addrs.any(|addr| TcpStream::connect_timeout(&addr, TCP_PROBE_TIMEOUT).is_ok())
            })
            .unwrap_or(false),
    }
}
