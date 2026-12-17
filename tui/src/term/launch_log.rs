//! 转交 Windows Terminal 时的失败日志。`--from-gui` 那个进程没有可见窗口，双击转交时也还没进
//! 全屏、马上就要退出，往屏幕上打印没人看得到，所以写到数据根下的日志文件：
//! `<数据根>\logs\stabledge-tui-launch.log`（数据根即桥文件所在目录）。只在出错时追加一行，
//! 写不了就算了。

// 只有 Windows 上的转交路径会写。
#![cfg_attr(not(windows), allow(dead_code))]

use std::io::Write as _;
use std::path::PathBuf;

/// 数据根下的日志目录（与宿主同名）。
const LOGS_DIR: &str = "logs";
/// 日志文件名。
const LOG_FILE: &str = "stabledge-tui-launch.log";
/// 每行开头的本地时刻。
const TIME_FORMAT: &str = "%Y-%m-%d %H:%M:%S";

fn log_path() -> Option<PathBuf> {
    let bridge = crate::bridge::bridge_file_path();
    Some(bridge.parent()?.join(LOGS_DIR).join(LOG_FILE))
}

/// 追加一行；任何一步失败都静默放弃。
pub fn write(message: &str) {
    let Some(path) = log_path() else {
        return;
    };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    else {
        return;
    };
    let now = chrono::Local::now().format(TIME_FORMAT);
    let _ = writeln!(file, "{now} {message}");
}
