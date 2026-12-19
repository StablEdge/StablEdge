//! `chrome_locate` 在 Linux 上真正读环境、起 `--version` 子进程的部分；查找逻辑本身在
//! `chrome_locate.rs`，是纯函数。

use super::{exe_from_lookup, locate_in, ChromeLookup, CANDIDATES, UNSUPPORTED_PACKAGINGS};
use crate::agent_browser::backend::BackendResult;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

const ENV_PATH: &str = "PATH";
const VERSION_ARG: &str = "--version";
/// `--version` 正常几十毫秒返回；经 snap 这类包装启动的冷启动要几秒。卡住时不能拖住调用方。
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
const VERSION_POLL_INTERVAL: Duration = Duration::from_millis(10);
/// 任一执行位（属主 / 属组 / 其他）。
const MODE_ANY_EXEC: u32 = 0o111;

/// 在本机按候选表找浏览器。会起短命子进程并轮询等待，只在阻塞线程里调用。
fn locate_browser() -> ChromeLookup {
    let path_var = std::env::var_os(ENV_PATH);
    locate_in(
        &CANDIDATES,
        &UNSUPPORTED_PACKAGINGS,
        path_var.as_deref(),
        &is_executable_file,
        &version_output,
    )
}

/// 现找一次：给出可执行文件路径，找不到、太旧时是工具错误。同样只在阻塞线程里调用。
pub fn resolve_exe() -> BackendResult<PathBuf> {
    let lookup = locate_browser();
    if let ChromeLookup::Found(install) = &lookup {
        tracing::info!(
            target: "stabledge::agent_browser",
            exe = %install.exe.display(),
            browser = install.browser,
            major = install.major_version,
            "agent browser backend: browser located"
        );
    }
    exe_from_lookup(lookup)
}

/// 跟随软链后是普通文件且带执行位。
fn is_executable_file(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.permissions().mode() & MODE_ANY_EXEC != 0)
        .unwrap_or(false)
}

fn version_output(exe: &Path) -> Option<String> {
    let mut child = crate::process::no_window::std_command(exe)
        .arg(VERSION_ARG)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + VERSION_TIMEOUT;
    // 输出只有一行，远小于管道缓冲区，等退出后再读不会把子进程堵住。
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(VERSION_POLL_INTERVAL),
            Ok(None) | Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(Some(_)) => return None,
        }
    }
    let mut output = String::new();
    child.stdout.take()?.read_to_string(&mut output).ok()?;
    Some(output)
}
