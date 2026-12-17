//! 会拼进 URL 路径的 id 的确定性校验：只允许安全字符，避免拼出 `../` 或查询串。

/// 路径段里 id 的上限（UUID 36、request_id ≤64，契约 §0 第 15 条）。
pub const PATH_ID_MAX_CHARS: usize = 64;

fn path_safe(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-' || c == '_'
}

/// `[A-Za-z0-9_-]{1,64}`：share_uuid、request_id 这类会拼进 URL 路径的 id。
pub fn is_path_id(value: &str) -> bool {
    !value.is_empty() && value.chars().count() <= PATH_ID_MAX_CHARS && value.chars().all(path_safe)
}
