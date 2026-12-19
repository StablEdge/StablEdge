pub mod approval_ticket;
pub mod archive_extract;
pub mod auth;
#[cfg(test)]
mod auth_tests;
pub mod code_run;
mod code_run_js;
mod creator_keyring;
pub mod credential_registry;
pub mod error;
pub mod exec;
pub mod exec_guard;
pub mod exec_live;
pub mod fs_guard;
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod identity_scope;
#[cfg(test)]
mod identity_scope_tests;
pub mod keyring;
pub mod keyring_channel;
pub mod keyring_purge;
pub(crate) mod line_ending;
pub mod memory;
pub(crate) mod other_products;
pub mod outbound_mcp;
pub mod outbound_url;
pub mod path_norm;
pub mod plugin_pack_scope;
pub mod principal;
#[cfg(windows)]
pub(crate) mod private_acl;
pub mod product_scope;
pub mod redaction;
pub mod rule_admin;
pub mod rule_proposal;
pub mod sandbox;
pub mod secret_env;
pub mod server;
pub mod shell_timeout;
pub mod skill_install;
pub mod skill_script;
pub mod stream_digest;
pub mod subagent_report;
pub mod subagent_report_save;
pub(crate) mod system_open;
pub(crate) mod text_encoding;
pub(crate) mod text_encoding_stream;
pub mod thread_scope;
pub mod user_config;
/// Linux 上给 Worker 包目录里要当程序执行的文件补执行位（别的平台不动文件权限）。
#[cfg(target_os = "linux")]
pub(crate) mod worker_exec;
#[cfg(all(test, target_os = "linux"))]
mod worker_exec_tests;

pub use auth::AuthManager;
pub use fs_guard::FileSecurityGuard;
pub use keyring::{ApiKeyStore, AuthSession};
pub(crate) use system_open::{open_notification_settings, open_path, open_url, open_url_str};
pub use user_config::UserConfig;
