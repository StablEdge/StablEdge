//! `file://` URL → 本地路径的严格转换：只认本机盘符路径，其余形态一律拒绝。
//!
//! 这里只做「URL 能不能安全地对应到一个本地路径」，不做范围判定：范围交给
//! [`super::FileAccessJudge`]（即 fs_guard 那一套），它会 canonicalize 后再比对，
//! 大小写、8.3 短名、联接与符号链接都在那一步折叠。

use super::codes::{
    DEVICE_DETECTION_DECODES, DEVICE_PATH_MARKERS, FILE_SCHEME, FORBIDDEN_ENCODED_SEQUENCES,
    FORBIDDEN_PATH_CHARS, MAX_PATH_LEADING_SLASHES, MAX_URL_LEADING_SLASHES,
};
#[cfg(not(target_os = "macos"))]
use super::codes::RESERVED_DEVICE_NAMES;
#[cfg(not(target_os = "macos"))]
use std::path::Prefix;
use std::path::{Component, Path, PathBuf};
use url::Url;

/// 把 `file://` URL 转成本地绝对路径；不合规时返回拒绝原因（不带错误码前缀）。
///
/// WHATWG 解析已经做掉的：`localhost` 主机归空、反斜杠转 `/`、`..` 与 `%2e%2e` 折叠。
/// 这里再拒绝：
/// - 带主机名（UNC / 网络共享）：判定本身的 canonicalize 就会去连远端，泄露 NTLM 凭据；
/// - 编码后的分隔符与 NUL（`%5c` `%2f` `%00`）：解码后会改变路径切分；
/// - 非盘符前缀（`\\?\`、`\\.\`、UNC）与不带根的盘符相对路径；设备 / UNC 形态在解析前后各识别
///   一次（`reject_device_forms`）：解析会把 `////./C:/a` 折叠得像普通盘符路径，只看解析结果会漏；
/// - 备用数据流、通配字符、控制字符、末尾点或空格（Windows 会静默去掉，变成别名）、
///   保留设备名。
pub fn file_url_to_path(raw: &str) -> Result<PathBuf, String> {
    let raw = raw.trim();
    if let Some(rest) = strip_file_scheme(raw) {
        reject_device_forms(rest, MAX_URL_LEADING_SLASHES)?;
    }
    let url = Url::parse(raw).map_err(|e| format!("invalid file URL: {e}"))?;
    if url.scheme() != FILE_SCHEME {
        return Err(format!("not a file URL (scheme `{}`)", url.scheme()));
    }
    if url.host_str().is_some_and(|host| !host.is_empty()) {
        return Err("file URLs with a host (UNC / network share) are not allowed".to_string());
    }
    reject_device_forms(url.path(), MAX_PATH_LEADING_SLASHES)?;
    let encoded = url.path().to_ascii_lowercase();
    if let Some(sequence) = FORBIDDEN_ENCODED_SEQUENCES
        .iter()
        .find(|sequence| encoded.contains(*sequence))
    {
        return Err(format!(
            "file URL contains an encoded separator or NUL (`{sequence}`)"
        ));
    }
    // 只有盘符一段（`file:///C:`）时 url 库会产出不带根的 `C:`（相对当前目录），
    // debug 构建下还会触发它内部的断言，所以转换前先拒。
    // macOS 没有盘符：`file:///Users` 只有一段也是绝对路径，不做这项检查（保护清单 §51）。
    #[cfg(not(target_os = "macos"))]
    if url.path_segments().map_or(0, |segments| segments.count()) < 2 {
        return Err("file URL must include a root after the drive letter".to_string());
    }
    let path = url
        .to_file_path()
        .map_err(|_| "file URL does not map to a local drive path".to_string())?;
    check_local_path(&path)?;
    Ok(path)
}

/// `file:` 之后的部分（不区分大小写）；不是 `file:` 开头返回 `None`，交给解析后的 scheme 检查。
fn strip_file_scheme(raw: &str) -> Option<&str> {
    let scheme = raw.get(..FILE_SCHEME.len())?;
    let rest = raw[FILE_SCHEME.len()..].strip_prefix(':')?;
    scheme.eq_ignore_ascii_case(FILE_SCHEME).then_some(rest)
}

/// 识别设备命名空间 / 免解析前缀 / UNC 形态：先按 [`DEVICE_DETECTION_DECODES`] 还原编码与
/// 分隔符写法，再看前导斜杠是否超过 `max_leading_slashes`、是否含 `//./` / `//?/`。
/// 解析前用原始串（`file:` 之后），解析后用 URL 路径，两处只差允许的前导斜杠数。
fn reject_device_forms(text: &str, max_leading_slashes: usize) -> Result<(), String> {
    let mut decoded = text
        .trim_matches(|c: char| c.is_ascii_control() || c == ' ')
        .to_ascii_lowercase();
    for &(from, to) in DEVICE_DETECTION_DECODES {
        decoded = decoded.replace(from, to);
    }
    let leading = decoded.chars().take_while(|c| *c == '/').count();
    if leading > max_leading_slashes {
        return Err("file URL has extra leading slashes (UNC / device path)".to_string());
    }
    if let Some(marker) = DEVICE_PATH_MARKERS
        .iter()
        .find(|marker| decoded.contains(*marker))
    {
        return Err(format!(
            "file URL contains a device path marker (`{marker}`)"
        ));
    }
    Ok(())
}

/// 路径前缀只能是盘符（`C:\`）或其免解析写法（`\\?\C:\`）；设备命名空间（`\\.\`）、
/// UNC、`\\?\UNC\` / `\\?\GLOBALROOT\` 等一律拒。给直接拿本地路径的入口用（fs_guard 浏览器判定），
/// 要在碰文件系统之前调：canonicalize 一个管道或 UNC 路径本身就会去连接它。
#[cfg(not(target_os = "macos"))]
pub fn check_drive_prefix(path: &Path) -> Result<(), String> {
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

/// macOS：没有盘符 / UNC / 设备命名空间前缀，要求是以根 `/` 开头的绝对路径（保护清单 §51）。
/// 范围（含 `/dev`、其它账号目录）仍由 fs_guard 判定。
#[cfg(target_os = "macos")]
pub fn check_drive_prefix(path: &Path) -> Result<(), String> {
    match path.components().next() {
        Some(Component::RootDir) => Ok(()),
        _ => Err("only absolute paths are allowed".to_string()),
    }
}

/// macOS：根 + 只含普通段；段内规则只留控制字符与保留字符（Windows 的末尾点 / 空格、保留设备名
/// 在 APFS 上不会产生别名，不适用）。
#[cfg(target_os = "macos")]
pub fn check_local_path(path: &Path) -> Result<(), String> {
    let mut components = path.components();
    if components.next() != Some(Component::RootDir) {
        return Err("only absolute paths are allowed".to_string());
    }
    for component in components {
        match component {
            Component::Normal(name) => {
                let name = name.to_string_lossy();
                if name
                    .chars()
                    .any(|c| c.is_control() || FORBIDDEN_PATH_CHARS.contains(&c))
                {
                    return Err(format!(
                        "path segment `{name}` contains a reserved character (wildcard / control)"
                    ));
                }
            }
            _ => return Err("path contains relative or prefix segments".to_string()),
        }
    }
    Ok(())
}

/// 本地路径的形态检查：盘符 + 根 + 只含普通段。
#[cfg(not(target_os = "macos"))]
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

#[cfg(not(target_os = "macos"))]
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
