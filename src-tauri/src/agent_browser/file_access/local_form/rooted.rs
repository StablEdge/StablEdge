//! 没有盘符的系统（Linux、macOS）的本地路径形态：从根 `/` 起头 + 只含普通段。
//!
//! 和 Windows 那份（`drive.rs`）比，这里少的不是疏漏：
//! - 没有 UNC、设备命名空间、免解析前缀这些「路径写法本身就会去连别处」的形态。带主机名的
//!   `file://host/...` 在 `super::super::url` 里各系统一起拒；
//! - 没有保留设备名、备用数据流，系统也不会悄悄去掉末尾的点和空格，所以 `CON`、`a.txt:x`、
//!   `dir.` 在这里就是普通名字；
//! - `/dev`、`/proc` 下的东西和命名管道是真实存在的路径，不靠名字拦：能不能打开由范围判定决定，
//!   和 text_file 读文件是同一套规则。

use ::url::Url;
use std::path::{Component, Path};

/// URL 对不上一个本地路径时的原因。
pub const UNMAPPABLE_URL: &str = "file URL does not map to a local path";

const NOT_ABSOLUTE: &str = "only absolute paths are allowed";

/// URL 转成路径之前要看的形态：这类系统上没有要额外拒的（`file:///` 就是根目录）。
pub fn check_url_shape(_url: &Url) -> Result<(), String> {
    Ok(())
}

/// 路径必须从根起头。给直接拿本地路径的入口用（fs_guard 浏览器判定），在碰文件系统之前调：
/// 相对路径会按进程的当前目录去解析，不是调用方以为的那个位置。
pub fn check_path_root(path: &Path) -> Result<(), String> {
    if path.has_root() {
        Ok(())
    } else {
        Err(NOT_ABSOLUTE.to_string())
    }
}

/// 本地路径的形态检查：根 + 只含普通段。
pub fn check_local_path(path: &Path) -> Result<(), String> {
    let mut components = path.components();
    if components.next() != Some(Component::RootDir) {
        return Err(NOT_ABSOLUTE.to_string());
    }
    for component in components {
        match component {
            Component::Normal(name) => check_segment(&name.to_string_lossy())?,
            _ => return Err("path contains relative segments".to_string()),
        }
    }
    Ok(())
}

/// 段名里不收控制字符（换行、制表符等）：正常的文件不这样起名，放进日志和给模型的文案里还会串行。
fn check_segment(name: &str) -> Result<(), String> {
    if name.chars().any(char::is_control) {
        return Err(format!(
            "path segment `{}` contains a control character",
            name.escape_debug()
        ));
    }
    Ok(())
}
