//! `workspace_search` / `workspace_replace` 域集中错误码（对应《工程化强制性要求》§九 E1）。
//!
//! 命令层把域内错误映射为 [`crate::commands::error::SerializableError`] 时，
//! `code` 只能取本文件常量；前端错误码字典需与此对齐。
//!
//! 只有图形版命令（解析检索根、rg 引擎、替换）用到的码只在 `gui` 下编；
//! `WORKSPACE_SEARCH_INVALID_REQUEST` SFTP 兜底遍历也用。

/// 入参不合法（空 query / 非法 mode / 非法正则等）。
pub const WORKSPACE_SEARCH_INVALID_REQUEST: &str = "WORKSPACE_SEARCH_INVALID_REQUEST";
/// 无法确定检索根目录：既没有激活工作区，全局回退用的 `projects_home` 也未配置。
#[cfg(feature = "gui")]
pub const WORKSPACE_SEARCH_NO_ACTIVE_WORKSPACE: &str = "WORKSPACE_SEARCH_NO_ACTIVE_WORKSPACE";
/// 请求携带的 `workspaceUuid` 与当前激活工作区不一致。
#[cfg(feature = "gui")]
pub const WORKSPACE_SEARCH_WORKSPACE_MISMATCH: &str = "WORKSPACE_SEARCH_WORKSPACE_MISMATCH";
/// 检索根路径未通过 `FileSecurityGuard` 校验。
#[cfg(feature = "gui")]
pub const WORKSPACE_SEARCH_PATH_DENIED: &str = "WORKSPACE_SEARCH_PATH_DENIED";
/// 本地 ripgrep 可执行文件不可用。
#[cfg(feature = "gui")]
pub const WORKSPACE_SEARCH_RG_UNAVAILABLE: &str = "WORKSPACE_SEARCH_RG_UNAVAILABLE";
/// ripgrep 进程执行失败（spawn / 非预期退出码）。
#[cfg(feature = "gui")]
pub const WORKSPACE_SEARCH_EXEC_FAILED: &str = "WORKSPACE_SEARCH_EXEC_FAILED";
/// 远端连接 / SFTP 操作失败。
#[cfg(feature = "gui")]
pub const WORKSPACE_SEARCH_REMOTE_FAILED: &str = "WORKSPACE_SEARCH_REMOTE_FAILED";

/// 替换请求入参不合法。
#[cfg(feature = "gui")]
pub const WORKSPACE_REPLACE_INVALID_REQUEST: &str = "WORKSPACE_REPLACE_INVALID_REQUEST";
/// 正则表达式非法或超出受限引擎能力。
#[cfg(feature = "gui")]
pub const WORKSPACE_REPLACE_REGEX_INVALID: &str = "WORKSPACE_REPLACE_REGEX_INVALID";
/// 预览 token 不存在 / 已被使用 / 格式非法。
#[cfg(feature = "gui")]
pub const WORKSPACE_REPLACE_TOKEN_INVALID: &str = "WORKSPACE_REPLACE_TOKEN_INVALID";
/// 预览 token 已过期。
#[cfg(feature = "gui")]
pub const WORKSPACE_REPLACE_TOKEN_EXPIRED: &str = "WORKSPACE_REPLACE_TOKEN_EXPIRED";
/// 应用替换时写入失败（IO / 权限等）。
#[cfg(feature = "gui")]
pub const WORKSPACE_REPLACE_APPLY_FAILED: &str = "WORKSPACE_REPLACE_APPLY_FAILED";
/// 目标能力不支持（如 SSH 工作区当前不提供原子覆盖重命名，拒绝就地覆盖）。
#[cfg(feature = "gui")]
pub const WORKSPACE_REPLACE_UNSUPPORTED_CAPABILITY: &str =
    "WORKSPACE_REPLACE_UNSUPPORTED_CAPABILITY";
/// 单文件命中数超过受限引擎上限。
#[cfg(feature = "gui")]
pub const WORKSPACE_REPLACE_TOO_MANY_HITS: &str = "WORKSPACE_REPLACE_TOO_MANY_HITS";
