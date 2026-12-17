//! 主从对话错误码，登记见 `docs/error-codes.md` §15。

/// 把对话设为自己的从对话。
pub const THREAD_LINK_SELF: &str = "THREAD_LINK_SELF";
/// 对话不存在或是隐藏对话（子代理等）。
pub const THREAD_LINK_NOT_FOUND: &str = "THREAD_LINK_NOT_FOUND";
/// 超过一层：目标主对话本身是从对话，或要挂的对话自己有从对话。
pub const THREAD_LINK_DEPTH: &str = "THREAD_LINK_DEPTH";
/// 主对话名下从对话已满 [`super::constants::THREAD_LINK_MAX_SLAVES`]。
pub const THREAD_LINK_LIMIT: &str = "THREAD_LINK_LIMIT";
/// 关系已在别处变化：升主的对话已不是从对话，或排序列表与现有从对话不一致。
pub const THREAD_LINK_STATE_CONFLICT: &str = "THREAD_LINK_STATE_CONFLICT";
/// 读写 user.db 失败（可重试）。
pub const THREAD_LINK_STORE_FAILED: &str = "THREAD_LINK_STORE_FAILED";
