//! `remote/` 域集中错误码（对应《工程化强制性要求》§九 E1）。
//!
//! 所有 SSH / SFTP 失败经命令层包装为 [`crate::commands::error::SerializableError`]
//! 时，`code` 只能取本文件常量；前端 `src/platform/errorCodes.ts` 的
//! `SSH_*` / `SFTP_*` 常量与此一一对齐。

/// 认证失败（密码 / 公钥 / passphrase 错误，或服务器拒绝）。不可重试。
pub const SSH_AUTH_FAILED: &str = "SSH_AUTH_FAILED";

/// 主机公钥指纹与已信任记录不符（可能中间人）。阻断，不可重试，需用户处理。
pub const SSH_HOST_KEY_MISMATCH: &str = "SSH_HOST_KEY_MISMATCH";

/// 首次连接、尚未信任该主机指纹。前端据此弹出指纹确认对话框。
pub const SSH_HOST_KEY_UNKNOWN: &str = "SSH_HOST_KEY_UNKNOWN";

/// 连接 / 握手失败或超时。瞬时错误，可重试。
pub const SSH_CONNECT_FAILED: &str = "SSH_CONNECT_FAILED";

/// 已建立的连接在使用期间断开。可重试（触发重连）。
pub const SSH_DISCONNECTED: &str = "SSH_DISCONNECTED";

/// SSH profile 记录读写失败（DB / keyring）。
pub const SSH_PROFILE_OP_FAILED: &str = "SSH_PROFILE_OP_FAILED";

/// 引用了不存在的 profile id。
pub const SSH_PROFILE_NOT_FOUND: &str = "SSH_PROFILE_NOT_FOUND";

/// SFTP 文件操作失败（stat / list / read / write / rename / delete / copy）。
pub const SFTP_OP_FAILED: &str = "SFTP_OP_FAILED";

/// SFTP 目标路径不在允许边界内（远程白名单守卫拒绝）。
pub const SFTP_PATH_DENIED: &str = "SFTP_PATH_DENIED";

/// 该操作仅对本地项目有效（如"在资源管理器中显示"），远程项目返回此码。
pub const SSH_LOCAL_ONLY_OPERATION: &str = "SSH_LOCAL_ONLY_OPERATION";
