//! Linux 上怎么拉起宿主（`spawn.rs` 文件头说的「别的平台以新文件补拉起方式」）。
//!
//! 命令是 `setsid <宿主> [宿主自己的参数]`：
//! - `setsid` 把宿主放进新会话、脱离终端：终端里的 Ctrl+C（INT）和关终端（HUP）都到不了它
//!   （[`crate::no_window`] 在非 Windows 上是空操作）。拉起的子进程不是进程组组长，`setsid`
//!   直接 exec、不再 fork，PID 不变，[`super::poll_spawned`] 看到的仍是宿主的退出码。
//! - 不套私有会话总线（12-02 用户定凭据「有钥匙串就存钥匙串，没有才存文件」）：宿主沿用本终端
//!   继承下来的会话总线（SSH 登录时 systemd 给的 `/run/user/<uid>/bus` 也算），本机钥匙串能用就
//!   存钥匙串；没有总线或钥匙串不能用时宿主自己改存文件（宿主 `security/keyring/backend.rs`），
//!   不靠客户端设标记。套私有总线反而会把已解锁的桌面钥匙串挡在外面。
//! - 不套 `xvfb-run`（瘦身-10）：纯终端宿主 `stabledge-host` 不链 GTK / WebKit，不要显示器。
//!
//! 判断逻辑都是纯函数，单测见 `spawn_linux_tests.rs`。

use std::ffi::OsStr;
use std::path::Path;
use std::process::Command;

use crate::i18n::t;

/// 新开会话（util-linux）。
pub(super) const SETSID: &str = "setsid";
const PATH_ENV: &str = "PATH";
/// 找不到 `setsid` 时的提示（语言键）。
const NO_SETSID_KEY: &str = "tui:cli.noSetsid";

/// 本机有没有 `setsid`。没有时报错：拉起会失败或挂在本终端上，客户端只会白等到超时，先说清楚。
pub(super) fn ensure_setsid() -> Result<(), String> {
    let path = std::env::var_os(PATH_ENV);
    if on_path(SETSID, path.as_deref()) {
        Ok(())
    } else {
        Err(t(NO_SETSID_KEY))
    }
}

/// 给以 [`SETSID`] 为程序的命令补上宿主；宿主自己的参数由调用方接着补。
pub(super) fn wrap(command: &mut Command, exe: &Path) {
    command.arg(exe);
}

/// `program` 是否在 `path`（`PATH` 的值）的某个目录里。
fn on_path(program: &str, path: Option<&OsStr>) -> bool {
    path.is_some_and(|path| std::env::split_paths(path).any(|dir| dir.join(program).is_file()))
}

#[cfg(test)]
#[path = "spawn_linux_tests.rs"]
mod tests;
