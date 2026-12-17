//! 调 `gsettings get <schema> <key>`（只在 Linux 上编译）。
//!
//! 带超时：dconf / D-Bus 卡住时杀掉子进程按「读不到」处理，不让取壁纸挂住宿主。
//! 只在阻塞线程池里调用（轮询等待会占住当前线程）。

use std::io::Read;
use std::process::Stdio;
use std::time::Instant;

use super::constants::{
    GSETTINGS_GET, GSETTINGS_POLL_INTERVAL, GSETTINGS_PROGRAM, GSETTINGS_TIMEOUT,
};

/// 原始标准输出；命令不存在、非零退出、超时或输出不是 UTF-8 时为 `None`。
pub fn get(schema: &str, key: &str) -> Option<String> {
    let mut child = crate::process::no_window::std_command(GSETTINGS_PROGRAM)
        .args([GSETTINGS_GET, schema, key])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + GSETTINGS_TIMEOUT;
    // 输出只有一行，远小于管道缓冲区，等退出后再读不会把子进程堵住。
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(GSETTINGS_POLL_INTERVAL),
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
