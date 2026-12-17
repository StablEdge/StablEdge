//! 渠道 tauri 命令薄入口，按领域分子模块：
//!
//! - [`account`]：渠道配置读写与账号凭据（keyring）；
//! - [`session`]：名单外会话的待批准 / 放行 / 忽略，及向已放行会话主动发文本；
//! - [`connector`]：连接器启动 / 状态 / 停止与开机自启。
//!
//! 命令一律经 glob `pub use` 重导出（连同 tauri / specta 宏生成的配套项），外部注册路径
//! 保持 `channel::commands::<name>` 不变；渠道内部共用的 `autostart` / `admit_peer` 另行
//! 显式透出，供 `runner` / `peer_admission` / `account_commands` 沿用原路径。
mod account;
mod connector;
mod session;

// 三处 glob 只透出 tauri 命令，纯终端组合里没有可导出的项。
#[cfg(feature = "gui")]
pub use account::*;
#[cfg(feature = "gui")]
pub use connector::*;
#[cfg(feature = "gui")]
pub use session::*;

pub(super) use account::persist_config;
pub(super) use connector::{account_keys, autostart, start_payload};
pub(super) use session::admit_peer;

pub const CHANNEL_CONFIG_SAVE_FAILED: &str = "CHANNEL_CONFIG_SAVE_FAILED";
pub const CHANNEL_SECRET_SAVE_FAILED: &str = "CHANNEL_SECRET_SAVE_FAILED";
pub const CHANNEL_SECRET_INVALID: &str = "CHANNEL_SECRET_INVALID";
pub const CHANNEL_ACCOUNT_UNKNOWN: &str = "CHANNEL_ACCOUNT_UNKNOWN";
