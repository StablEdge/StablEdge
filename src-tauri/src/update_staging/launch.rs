//! 「重启并更新」：分离启动已下载的安装包。
//!
//! 分离启动的做法（不接宿主的标准流、不收编进宿主 Job）和退出时静默安装共用一份，
//! 见 [`crate::update_exit_install::launch`]；这里只定这条路径传什么参数。
//!
//! 不带 `/ARGS`：更新插件会把本次启动的命令行参数原样传给装完后重新打开的应用，
//! 开机启动拉起的那次带着 `--autostart`，重新打开后窗口就不出来了。

use std::io;
use std::path::Path;

use crate::update_exit_install::launch::spawn_detached;

use super::constants::RESTART_INSTALL_ARGS;

/// 启动成功返回安装器的进程号。
pub(super) fn spawn_restart_install(installer: &Path) -> io::Result<u32> {
    spawn_detached(installer, &RESTART_INSTALL_ARGS)
}
