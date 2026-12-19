//! Windows 的本地路径形态：盘符 + 根 + 只含普通段。
//!
//! 这里的三个检查原样来自 `url.rs`（拆出来是为了给没有盘符的系统另放一份），规则和给模型的原因
//! 一个字没改。

use super::super::codes::{FORBIDDEN_PATH_CHARS, RESERVED_DEVICE_NAMES};
use ::url::Url;
use std::path::{Component, Path, Prefix};

/// URL 对不上一个本地路径时的原因。
pub const UNMAPPABLE_URL: &str = "file URL does not map to a local drive path";

/// URL 转成路径之前要看的形态。
///
/// 只有盘符一段（`file:///C:`）时 url 库会产出不带根的 `C:`（相对当前目录），
/// debug 构建下还会触发它内部的断言，所以转换前先拒。
pub fn check_url_shape(url: &Url) -> Result<(), String> {
    if url.path_segments().map_or(0, |segments| segments.count()) < 2 {
        return Err("file URL must include a root after the drive letter".to_string());
    }
    Ok(())
}

/// 路径前缀只能是盘符（`C:\`）或其免解析写法（`\\?\C:\`）；设备命名空间（`\\.\`）、
/// UNC、`\\?\UNC\` / `\\?\GLOBALROOT\` 等一律拒。给直接拿本地路径的入口用（fs_guard 浏览器判定），
/// 要在碰文件系统之前调：canonicalize 一个管道或 UNC 路径本身就会去连接它。
pub fn check_path_root(path: &Path) -> Result<(), String> {
    match path.components().next() {
        Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) =>
        {
            Ok(())
        }
        _ => {
            Err("only drive-letter paths are allowed (no UNC or \\\\.\\ device paths)".to_string())
        }
    }
}

/// 本地路径的形态检查：盘符 + 根 + 只含普通段。
pub fn check_local_path(path: &Path) -> Result<(), String> {
    let mut components = path.components();
    let drive = matches!(
        components.next(),
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_))
    );
    if !drive || components.next() != Some(Component::RootDir) {
        return Err(
            "only absolute drive-letter paths are allowed (no UNC, \\\\?\\ or device paths)"
                .to_string(),
        );
    }
    for component in components {
        match component {
            Component::Normal(name) => check_segment(&name.to_string_lossy())?,
            _ => return Err("path contains relative or prefix segments".to_string()),
        }
    }
    Ok(())
}

fn check_segment(name: &str) -> Result<(), String> {
    if name
        .chars()
        .any(|c| c.is_control() || FORBIDDEN_PATH_CHARS.contains(&c))
    {
        return Err(format!(
            "path segment `{name}` contains a reserved character (stream / wildcard / control)"
        ));
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err(format!(
            "path segment `{name}` ends with a dot or space, which Windows silently strips"
        ));
    }
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    if RESERVED_DEVICE_NAMES
        .iter()
        .any(|device| stem.eq_ignore_ascii_case(device))
    {
        return Err(format!("path segment `{name}` is a reserved device name"));
    }
    Ok(())
}
