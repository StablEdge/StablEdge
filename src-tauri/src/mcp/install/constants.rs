//! Agent 安装本地 MCP（W3 mcp_install）的常量：启动器白名单、风险码、预览票据时效。
//!
//! 风险评估只在宿主做（结构文档 §2.1）；sidecar 与前端只转述这里给出的风险码。

use super::super::constants::APPROVAL_TTL;
use super::super::constants_text::SOURCE_IMPORT;
use std::time::Duration;

/// 不标红的启动器（不区分大小写，可带 [`LAUNCHER_EXTENSIONS`] 里的后缀）。
pub const MCP_LAUNCHER_ALLOWLIST: &[&str] = &["node", "npx", "uvx", "python", "python3", "uv"];

/// 启动时现从包仓库下载并安装服务器的启动器；SAC 开着时取回的扩展模块会被拦（风险码见 `crate::sac`）。
pub const MCP_FETCHING_LAUNCHERS: &[&str] = &["npx", "uvx"];

/// Windows 上启动器常见的可执行后缀；比对白名单前去掉。
pub const LAUNCHER_EXTENSIONS: &[&str] = &[".exe", ".cmd", ".bat"];

/// 命令里出现即视为「带路径」的分隔符。
pub const PATH_SEPARATORS: &[char] = &['/', '\\'];

/// 风险码：command 既不是绝对路径，也不在启动器白名单里。
pub const RISK_LAUNCHER_NOT_ALLOWLISTED: &str = "launcher_not_allowlisted";
/// 风险码：command 是相对路径（含分隔符但不是绝对路径）。
pub const RISK_RELATIVE_COMMAND: &str = "relative_command";
/// 风险码：环境变量里有凭据（凭据名或 `${secret:…}` 引用）。
pub const RISK_HAS_ENV_SECRETS: &str = "has_env_secrets";

/// 预览票据有效期：与 MCP 调用审批票据相同（10 分钟）。
pub const INSTALL_TOKEN_TTL: Duration = APPROVAL_TTL;
/// 同时挂起的预览票据上限；超出时淘汰最老的一张。
pub const INSTALL_PENDING_MAX: usize = 64;

/// 写入后一律停用、未信任：启用必须由用户在设置页打开并过信任卡。
pub const INSTALLED_SERVER_ENABLED: bool = false;
/// 落库来源：沿用导入来源，不新增来源值（前端「来源」标签照常显示为导入）。
pub const INSTALL_RECORD_SOURCE: &str = SOURCE_IMPORT;

/// 多条错误拼接成一条消息时的分隔符。
pub const MESSAGE_SEPARATOR: &str = "; ";
