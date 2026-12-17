//! 用户主题（`.sdt`）的宿主核心：包的安全导入、校验、存储、激活状态、设备级登录页副本、
//! 导出与 Skill 打包。只依赖标准库、`zip`、`image` 与 `security::archive_extract`，不依赖命令层；
//! `commands/ui_theme` 与 Skill 网关路由 `security/server/routes/theme.rs` 都是它的薄入口。
//!
//! 存储布局见《全量可自定义主题方案》4.1：账号级 `<user_root>/themes`（`user.ui_theme`），
//! 设备级 `<config_dir>/login-theme`（`machine.login_theme`），两者都只存本机。

pub mod active;
pub mod asset_refs;
pub mod codes;
pub mod color_syntax;
pub mod constants;
pub mod contrast;
#[cfg(feature = "gui")]
pub mod disk;
pub mod entry_names;
pub mod error;
pub mod export;
#[rustfmt::skip]
pub mod generated_tokens;
pub mod ids;
pub mod image_reencode;
#[cfg(feature = "gui")]
pub mod import;
pub mod inspect;
pub mod layout;
#[cfg(feature = "gui")]
pub mod login_copy;
pub mod manifest;
pub mod manifest_check;
pub mod materialize;
pub mod pack;
#[cfg(feature = "gui")]
pub mod progress;
pub mod report;
#[cfg(feature = "gui")]
pub mod samples;
pub mod scan;
pub mod sfnt;
#[cfg(feature = "gui")]
pub mod shell_leftover;
pub mod sniff;
pub mod store;
pub mod svg_sanitize;
pub mod token_spec;
pub mod tokens;
pub mod validate;
pub mod value_syntax;
pub mod verify;
#[cfg(feature = "gui")]
pub mod window_icon;

#[cfg(all(test, feature = "gui"))]
#[path = "exchange_tests.rs"]
mod exchange_tests;
#[cfg(all(test, feature = "gui"))]
#[path = "import_reject_tests.rs"]
mod import_reject_tests;
#[cfg(all(test, feature = "gui"))]
#[path = "import_tests.rs"]
mod import_tests;
#[cfg(all(test, feature = "gui"))]
#[path = "login_copy_tests.rs"]
mod login_copy_tests;
#[cfg(all(test, feature = "gui"))]
#[path = "samples_tests.rs"]
mod samples_tests;
#[cfg(all(test, feature = "gui"))]
#[path = "store_tests.rs"]
mod store_tests;
#[cfg(all(test, feature = "gui"))]
mod test_support;

use std::path::{Path, PathBuf};

/// `<user_root>/themes`。
pub fn themes_root(user_root: &Path) -> PathBuf {
    user_root.join(constants::THEMES_DIR)
}

/// `<config_dir>/login-theme`。
#[cfg(feature = "gui")]
pub fn login_theme_root(config_dir: &Path) -> PathBuf {
    config_dir.join(constants::LOGIN_THEME_DIR)
}

/// 当前时间（Unix 毫秒）。系统时钟早于 1970 时记 0，不影响任何校验。
#[cfg(feature = "gui")]
pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or_default()
}
