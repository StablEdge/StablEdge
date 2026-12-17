//! `credential_*` 域集中错误码（对应《工程化强制性要求》§九 E1）。
//!
//! 命令层映射为 [`crate::commands::error::SerializableError`] 时 `code` 只取本文件常量；
//! `docs/error-codes.md` 同步登记。租约类错误码仍由 [`super::LeaseError::code`] 给出。

/// `credential_session_install` 的 `baseUrl` 不是服务器表里已登记的 UB 源站（Q-104，
/// 见 [`super::origin_allowlist`]）：宿主拒绝接管会话，不会带着凭证访问该地址。
pub const CREDENTIAL_ORIGIN_NOT_REGISTERED: &str = "CREDENTIAL_ORIGIN_NOT_REGISTERED";
