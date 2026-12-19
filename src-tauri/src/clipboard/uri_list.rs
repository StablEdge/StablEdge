//! 文件管理器复制文件时放进剪贴板的 URI 列表 → 本地路径（纯函数，单测直接喂字节）。
//!
//! 两种格式用同一个解析：
//! - `text/uri-list`（RFC 2483）：每行一个 URI，`#` 开头是注释，行尾可能是 CRLF；
//! - `x-special/gnome-copied-files`：首行是 `copy` / `cut`，其后每行一个 URI。首行不是 URI，
//!   解析失败自然跳过。
//!
//! 只收本机的 `file:` URI（主机为空或 `localhost`），百分号编码按字节解开；`sftp:` 等远程位置
//! 没有本地路径，跳过。

use std::path::PathBuf;

/// 唯一接受的 URI 方案。
const FILE_SCHEME: &str = "file";

/// 把 URI 列表解析成本地路径，保持原顺序；无法转成本地路径的行跳过。
pub(super) fn parse_file_uris(bytes: &[u8]) -> Vec<PathBuf> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(|line| line.trim_matches(|c: char| c.is_whitespace() || c == '\0'))
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| url::Url::parse(line).ok())
        .filter(|uri| uri.scheme() == FILE_SCHEME)
        .filter_map(|uri| uri.to_file_path().ok())
        .collect()
}

#[cfg(test)]
#[path = "uri_list_tests.rs"]
mod tests;
