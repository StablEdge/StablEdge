//! 本地数据定位的单一来源，宿主（`src-tauri`）与安装器外壳（`installer/`）共用。
//!
//! 安装器要在不启动 App 的前提下判断「装完能不能打开」，必须与宿主算出完全相同的
//! 账号目录与数据版本。`user_id_to_hash` 的回退分支依赖 `DefaultHasher`，只有同一份代码、
//! 同一 Rust 版本编译才能保证结果一致，所以这些逻辑只能放在这里，不得在任一侧另写一份。
//!
//! 读 `system.db` / `user.db` 的部分（账号目录、当前账号、数据版本）在默认开启的 `sqlite`
//! feature 里；只要数据根与宿主锁的使用方（终端客户端）关掉它就不编 SQLite。

#[cfg(feature = "sqlite")]
mod accounts;
mod backups;
mod host_runtime;
mod layout;
#[cfg(feature = "sqlite")]
mod locate;
#[cfg(feature = "sqlite")]
mod schema;
mod scope;
mod self_check;

#[cfg(feature = "sqlite")]
pub use accounts::{account_display_names, list_account_dirs, AccountDir};
pub use backups::{
    upgrade_backups_dir, upgrade_snapshot_file_name, UPGRADE_BACKUPS_DIR, UPGRADE_MANIFEST_FILE,
    UPGRADE_SNAPSHOT_KEEP_LAUNCHES, UPGRADE_SNAPSHOT_KEEP_MS,
};
pub use host_runtime::*;
pub use layout::{
    default_config_dir, tenant_user_root, user_id_to_hash, DATA_DIR_NAME, DEFAULT_TENANT_ID,
    SYSTEM_DB_FILE, TENANTS, USERS, USER_DB_FILE,
};
#[cfg(feature = "sqlite")]
pub use locate::{locate_current_account, CurrentAccount, LocateError};
#[cfg(feature = "sqlite")]
pub use schema::{
    read_schema_version, read_schema_version_at, SYSTEM_SCHEMA_VERSION, USER_SCHEMA_VERSION,
};
pub use scope::{storage_keys, IdentityKeys, StorageKeys};
pub use self_check::{
    bridge_file_in, is_self_check_root, SELF_CHECK_DIR_PREFIX, SELF_CHECK_HOST_ARG,
};
