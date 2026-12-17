//! 宿主凭据存在哪：系统凭据管理器，或者（只在 Windows、本登录会话没有凭据集时）本地文件。
//!
//! 冷启动时（`app_lifecycle::startup_steps` 的 `InitHostLogging`，早于任何凭据存取）定一次，
//! 之后整个进程不变。只有 [`logon_probe`](self::logon_probe) 探到 `ERROR_NO_SUCH_LOGON_SESSION`
//! （SSH 密钥登录、WinRM 这类没有凭据集的网络登录会话）才改存文件：用
//! `keyring::set_default_credential_builder` 换上文件后端，所有经 `keyring::Entry::new` 的调用方
//! 自动落到文件，不逐处特判。探到别的错误照旧用凭据管理器、照旧报错；交互式登录下除了那一次
//! 只读探测，什么都不变。macOS、Linux 在本分支上永远是 [`CredentialBackend::System`]。
//!
//! 文件**不加密**、不用 DPAPI（DPAPI 的用户主密钥同样要靠登录凭据解开，没有凭据集的会话里
//! 指望不上），只靠 ACL 保护：目录与文件属主是本用户、DACL 受保护且只给本用户和 SYSTEM，读之前
//! 核对，不符就拒读、不修。能以本用户身份读文件的人（以及管理员）就能拿到凭据。
//!
//! 位置：`%LOCALAPPDATA%\<数据目录名>\credentials`（`choose_windows::credentials_dir`），不放会漫游的
//! `%APPDATA%`，免得明文凭据随漫游配置或文件夹重定向复制到文件服务器上。
//!
//! 分层照抄 Linux 线（C1 `ef882fe58`）：`file_vault` 管布局与读写（一个条目一个文件：
//! `<服务名转义>/<条目名 SHA-256>.json`）、`file_atomic` 管原子写，这两层与平台无关、不碰权限；
//! `file_credential` 接到 `keyring` 库；权限层是 `file_perms_windows`（对外以 `file_perms` 之名
//! 出现，与 C1 的 Unix 版同名同签名，权限规则在 `security::private_acl`）。
//! **不迁回**：凭据管理器又能用了（比如改用桌面交互登录）也不把文件搬回去，两边各存各的；
//! 文件留到在无凭据集的会话里退出登录（删条目）或卸载时清掉。

#[cfg(windows)]
mod choose_windows;
#[cfg(windows)]
mod file_atomic;
#[cfg(windows)]
mod file_credential;
#[cfg(windows)]
mod file_perms_windows;
#[cfg(windows)]
mod file_vault;
#[cfg(all(test, windows))]
mod file_vault_tests;
#[cfg(windows)]
mod logon_probe;
#[cfg(all(test, windows))]
mod logon_probe_tests;
pub(crate) mod unsaved_session;

#[cfg(windows)]
use choose_windows::choose;
#[cfg(windows)]
pub(crate) use choose_windows::remove_credential_files;
// `file_vault`、`file_atomic` 按 `super::file_perms` 调权限层；Windows 上接到 ACL 版。
#[cfg(windows)]
use file_perms_windows as file_perms;

use std::path::PathBuf;
use std::sync::OnceLock;

/// 放凭据文件的目录名（在本机应用目录下；定义在数据根，产品目录保护也用它）。
#[cfg(windows)]
pub(crate) const CREDENTIALS_DIR_NAME: &str = crate::storage::data_root::CREDENTIALS_DIR;

/// 本进程的凭据存放处。
#[derive(Debug, Clone, PartialEq, Eq)]
// `File` 只在 Windows 上会构造。
#[cfg_attr(not(windows), allow(dead_code))]
pub enum CredentialBackend {
    /// 系统凭据库（Windows 凭据管理器、macOS 钥匙串、Linux Secret Service）。
    System,
    /// 本地文件；`path` 是放凭据文件的目录。
    File { path: PathBuf },
}

static BACKEND: OnceLock<CredentialBackend> = OnceLock::new();

/// 本进程的凭据存放处；第一次调用时探测并定下来，之后不变。
pub fn credential_backend() -> CredentialBackend {
    BACKEND.get_or_init(choose).clone()
}

/// 凭据是不是存在本地文件里。
#[cfg(windows)]
pub(crate) fn uses_files() -> bool {
    matches!(BACKEND.get_or_init(choose), CredentialBackend::File { .. })
}

/// 非 Windows：本分支不探测，永远是系统凭据库。
#[cfg(not(windows))]
fn choose() -> CredentialBackend {
    CredentialBackend::System
}
