//! 分离启动内核安装包。退出时静默安装和「重启并更新」共用，传的参数不同。
//!
//! 宿主启动它之后马上就退出，所以它不能跟着宿主一起结束：不接宿主的标准流，
//! 不进宿主 Job（[`crate::process::host_job`] 只收显式收编的子进程，这里不收编）。
//! 内核按「仅为我」安装，不需要提权，直接创建进程即可。

use std::io;
use std::path::Path;

/// 用 `args` 启动 `installer`，成功返回内核的进程号。
#[cfg(target_os = "windows")]
pub(crate) fn spawn_detached(installer: &Path, args: &[&str]) -> io::Result<u32> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    use windows_sys::Win32::System::Threading::{CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS};

    Command::new(installer)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .map(|child| child.id())
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn spawn_detached(_installer: &Path, _args: &[&str]) -> io::Result<u32> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        super::constants::UNSUPPORTED_PLATFORM,
    ))
}
