//! 会话总线连接与 probe 前的快速检查。这个程序在没有桌面的机器上也会跑（纯终端包是同一个主程序），
//! 所以这里不拉起服务、不连 PipeWire，缺什么都要马上返回。

use std::ffi::OsString;
use std::path::PathBuf;
use std::time::Duration;

use zbus::blocking::{connection, Connection, Proxy};
use zbus::proxy::CacheProperties;

const BUS_NAME: &str = "org.freedesktop.DBus";
const BUS_PATH: &str = "/org/freedesktop/DBus";
/// PipeWire 客户端默认连的 socket 名；`PIPEWIRE_REMOTE` 可以改它。
const PIPEWIRE_DEFAULT_REMOTE: &str = "pipewire-0";
const PIPEWIRE_REMOTE_VAR: &str = "PIPEWIRE_REMOTE";
/// libpipewire 找 socket 时依次看的目录变量。
const PIPEWIRE_RUNTIME_VARS: [&str; 2] = ["PIPEWIRE_RUNTIME_DIR", "XDG_RUNTIME_DIR"];

/// 新开一条会话总线连接。每次方法调用最多等 `timeout`：服务装了但起不来时，
/// 总线默认要等二十多秒才回错。
pub(super) fn connect(timeout: Duration) -> zbus::Result<Connection> {
    connection::Builder::session()?
        .method_timeout(timeout)
        .build()
}

/// 不缓存属性：缓存会额外订阅 PropertiesChanged，而这里每个属性只读一次。
pub(super) fn proxy<'p>(
    conn: &Connection,
    destination: &'static str,
    path: &'p str,
    iface: &'static str,
) -> zbus::Result<Proxy<'p>> {
    zbus::blocking::proxy::Builder::<Proxy<'p>>::new(conn)
        .destination(destination)?
        .path(path)?
        .interface(iface)?
        .cache_properties(CacheProperties::No)
        .build()
}

/// `name` 现在在总线上，或者装了、能被拉起。两样都不是就不去调它：调了总线会先试着拉起再超时。
pub(super) fn name_reachable(conn: &Connection, name: &str) -> zbus::Result<bool> {
    let bus = proxy(conn, BUS_NAME, BUS_PATH, BUS_NAME)?;
    let owned: bool = bus.call("NameHasOwner", &(name,))?;
    if owned {
        return Ok(true);
    }
    let activatable: Vec<String> = bus.call("ListActivatableNames", &())?;
    Ok(activatable.iter().any(|candidate| candidate == name))
}

/// PipeWire 的 socket 文件在不在（只看文件、不连）。PipeWire 由 systemd 按 socket 拉起时，
/// 服务没起文件也已经在，那种情况算有。
pub(super) fn pipewire_socket() -> Option<PathBuf> {
    let remote = std::env::var_os(PIPEWIRE_REMOTE_VAR);
    let dirs = PIPEWIRE_RUNTIME_VARS.iter().filter_map(std::env::var_os);
    find_socket(remote, dirs)
}

fn find_socket(remote: Option<OsString>, dirs: impl Iterator<Item = OsString>) -> Option<PathBuf> {
    let remote = PathBuf::from(remote.unwrap_or_else(|| PIPEWIRE_DEFAULT_REMOTE.into()));
    if remote.is_absolute() {
        return remote.exists().then_some(remote);
    }
    dirs.map(|dir| PathBuf::from(dir).join(&remote))
        .find(|path| path.exists())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("stabledge-pw-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn default_socket_is_found_in_the_first_dir_that_has_it() {
        let empty = scratch_dir("empty");
        let full = scratch_dir("full");
        std::fs::write(full.join(PIPEWIRE_DEFAULT_REMOTE), b"").unwrap();
        let dirs = [
            empty.clone().into_os_string(),
            full.clone().into_os_string(),
        ];
        let found = find_socket(None, dirs.into_iter());
        assert_eq!(found, Some(full.join(PIPEWIRE_DEFAULT_REMOTE)));
        let _ = std::fs::remove_dir_all(empty);
        let _ = std::fs::remove_dir_all(full);
    }

    #[test]
    fn missing_socket_reads_as_none() {
        let empty = scratch_dir("none");
        assert_eq!(
            find_socket(None, std::iter::once(empty.clone().into_os_string())),
            None
        );
        let absolute = empty.join("no-such-socket").into_os_string();
        assert_eq!(find_socket(Some(absolute), std::iter::empty()), None);
        let _ = std::fs::remove_dir_all(empty);
    }
}
