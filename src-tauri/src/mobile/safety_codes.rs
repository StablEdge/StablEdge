//! 对话安全档帧的错误码（docs/mode/手机安全档契约.md §8），宿主回给手机的 ack 只取这里的常量。

pub const BAD_REQUEST: &str = "bad_request";
pub const SAFETY_DISABLED: &str = "safety_disabled";
pub const KEY_REQUIRED: &str = "key_required";
pub const KEY_MISMATCH: &str = "key_mismatch";
pub const KEY_REJECTED: &str = "key_rejected";
pub const CHALLENGE_EXPIRED: &str = "challenge_expired";
pub const BAD_SIGNATURE: &str = "bad_signature";
pub const FORBIDDEN: &str = "forbidden";
pub const NOT_FOUND: &str = "not_found";
pub const INTERNAL: &str = "internal";

/// `forbidden` 在本功能里只表示这一种情况，放在 ack 的 `reason` 里。
pub const REASON_UNRESTRICTED: &str = "unrestricted_plugin_active";

/// 审计里额外用的 error_code，不上 wire。
pub const DEVICE_REVOKED: &str = "device_revoked";
