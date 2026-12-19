//! 宿主凭据存在哪：系统钥匙串 / 凭据管理器，或者本地文件。只有两种情况改存文件：Linux 无窗口
//! 宿主此刻没有能用的钥匙串（下面），Windows 本登录会话没有凭据集（见 `choose_windows`）。
//!
//! 冷启动时（启动步骤 `InitHostLogging`，早于任何凭据存取、早于第一次 `keyring::Entry::new`）
//! 定一次，之后整个进程不变。Linux 按用户 12-02 定的「有钥匙串就存钥匙串，没有才存文件」：
//! 1. 图形版（不是 `--headless`、也不是纯终端宿主）：一律系统钥匙串，不探测；锁着照旧走解锁流程，
//!    开机自启时钥匙串服务还没起来也不会被当成「没有钥匙串」。
//! 2. 无窗口宿主（纯终端宿主或 `--headless`）启动时探一次钥匙串（只读、每问 3 秒上限、不解锁）：
//!    - 坐在本机桌面前（`host::environment::gui_session`：有 `DISPLAY` 或 `WAYLAND_DISPLAY`、又不是
//!      SSH 登录，比如在桌面的终端里用）：
//!      服务没在跑时让总线按需拉起；能用或锁着都存钥匙串（锁着时登录会弹解锁框，有人能点），没有
//!      服务、没有默认钥匙串才存文件。
//!    - 其余（SSH 含 `ssh -X`、纯控制台）：只问已经在跑的服务（`availability::probe_running_only`，
//!      不拉起：拉起来也是锁着、没人能解，还要白等约 6 秒）；能用就存钥匙串，锁着、没在跑、
//!      没有会话总线都存文件。用的是本终端继承下来的会话总线，SSH 登录时 systemd 给的
//!      `/run/user/<uid>/bus` 也算，所以本机桌面开着、钥匙串已解锁时 SSH 进来也存钥匙串。
//!
//! 全进程只探这一次（结果放在 `OnceLock` 里），启动时记一行日志：哪一档、原因、用时、选了
//! `system` 还是 `file`。选了文件之后 `ensure_usable` 直接放行，不再探测。macOS 永远是
//! `System`，文件后端只在 Linux、Windows 上编译。
//!
//! 改存文件时用 `keyring::set_default_credential_builder` 换上文件后端（进程全局只装一次），
//! 所有经 `keyring::Entry::new` 的调用方（全仓只有 `guarded::with_system_entry` 一处调它）自动
//! 落到文件，不逐处特判。Linux 上两种存放处都装 `mirror::MirrorBuilder`，把钥匙串和凭据文件接成
//! 同一个条目：换了存放处也读得到另一边的凭据，不用重新登录；退出登录两边一起删（见 `mirror`）。
//! Windows 文件与凭据管理器不互相迁移，各存各的。
//!
//! 文件**不加密**：Linux 只靠文件权限（目录 0700、文件 0600，建时即是；读之前核对属主与权限，
//! 不符就拒读，不自动修）；Windows 只靠 ACL（属主本人、DACL 只给本人和 SYSTEM，不用 DPAPI）。
//! 能以本用户身份读文件的人就能拿到凭据。
//!
//! 位置：Linux `<数据根>/credentials/`，正式版即 `${XDG_CONFIG_HOME:-~/.config}/StablEdge/credentials/`，
//! 卸载软件包不删它；Windows `%LOCALAPPDATA%\<数据目录名>\credentials`（不放会漫游的 `%APPDATA%`），
//! 卸载勾了删除数据时删。要清就退出登录，或者删掉这个目录。
//! 分层：`file_vault` 管布局与读写、`file_atomic` 管原子写（这两层与平台无关，不碰权限），
//! `file_perms` 管权限（Linux 是 Unix 权限；Windows 是同名同签名的 `file_perms_windows`，规则在
//! `security::private_acl`），`file_credential` 接到 `keyring` 库，`mirror` 把它和钥匙串接起来（Linux），
//! `terminal_unlock` 让不在桌面前的纯终端宿主在终端里输密码解开 GNOME 钥匙串（Linux，Q-323 甲）。

#[cfg(all(test, target_os = "linux"))]
mod choose_tests;
#[cfg(windows)]
mod choose_windows;
#[cfg(any(target_os = "linux", windows))]
mod file_atomic;
#[cfg(any(target_os = "linux", windows))]
mod file_credential;
#[cfg(target_os = "linux")]
mod file_perms;
#[cfg(windows)]
mod file_perms_windows;
#[cfg(all(test, target_os = "linux"))]
mod file_temp_tests;
#[cfg(any(target_os = "linux", windows))]
mod file_vault;
#[cfg(all(test, target_os = "linux"))]
mod file_vault_tests;
#[cfg(all(test, windows))]
mod file_vault_windows_tests;
#[cfg(windows)]
mod logon_probe;
#[cfg(all(test, windows))]
mod logon_probe_tests;
#[cfg(target_os = "linux")]
mod mirror;
#[cfg(target_os = "linux")]
pub(crate) mod terminal_unlock;
pub(crate) mod unsaved_session;

#[cfg(windows)]
use choose_windows::choose;
// 卸载清理（`uninstall::purge_credentials`）按 `keyring::backend::remove_credential_files` 调。
#[cfg(windows)]
pub(crate) use choose_windows::remove_credential_files;
// `file_vault`、`file_atomic` 按 `super::file_perms` 调权限层；Windows 上接到 ACL 版。
#[cfg(windows)]
use file_perms_windows as file_perms;

use std::path::PathBuf;
use std::sync::OnceLock;
#[cfg(target_os = "linux")]
use std::time::Instant;

#[cfg(target_os = "linux")]
use super::availability::Availability;
#[cfg(target_os = "linux")]
use mirror::{MirrorBuilder, Primary};

/// 放凭据文件的目录名（Linux 在数据根下，Windows 在本机应用目录下；定义在数据根，产品目录保护也用它）。
#[cfg(any(target_os = "linux", windows))]
pub(crate) const CREDENTIALS_DIR_NAME: &str =
    crate::storage::data_root::protected_roots::CREDENTIALS_DIR;

/// 本进程的凭据存放处。
#[derive(Debug, Clone, PartialEq, Eq)]
// `File` 只在 Linux、Windows 上会构造。
#[cfg_attr(not(any(target_os = "linux", windows)), allow(dead_code))]
pub enum CredentialBackend {
    /// 系统钥匙串（Windows 凭据管理器、macOS 钥匙串、Linux Secret Service）。
    System,
    /// 本地文件；`path` 是放凭据文件的目录。
    File { path: PathBuf },
}

static BACKEND: OnceLock<CredentialBackend> = OnceLock::new();

fn current() -> &'static CredentialBackend {
    BACKEND.get_or_init(choose)
}

/// 本进程的凭据存放处；第一次调用时定下来，之后不变。
pub fn credential_backend() -> CredentialBackend {
    current().clone()
}

/// 凭据是不是存在本地文件里（此时不探测、不调系统钥匙串）。
#[cfg(any(target_os = "linux", windows))]
pub(crate) fn uses_files() -> bool {
    matches!(current(), CredentialBackend::File { .. })
}

/// 凭据目录：`<数据根>/credentials`。
#[cfg(target_os = "linux")]
fn credentials_dir() -> PathBuf {
    crate::storage::data_root::config_dir().join(CREDENTIALS_DIR_NAME)
}

/// 无窗口宿主探到这样的钥匙串时要不要改存文件。锁着时只有坐在本机桌面前才有人能点解锁框。
#[cfg(target_os = "linux")]
pub(crate) fn files_wanted(desktop: bool, found: &Availability) -> bool {
    match found {
        Availability::Usable => false,
        Availability::Locked => !desktop,
        Availability::NoService(_) | Availability::NoDefaultKeyring => true,
    }
}

/// 探测结果的档名，进日志。
#[cfg(target_os = "linux")]
pub(crate) fn tier(found: &Availability) -> &'static str {
    match found {
        Availability::Usable => "usable",
        Availability::NoService(_) => "no_service",
        Availability::NoDefaultKeyring => "no_default_keyring",
        Availability::Locked => "locked",
    }
}

/// 探测结果里要改存文件的那几种，带一句日志用的原因；`Usable` 为 `None`。
#[cfg(target_os = "linux")]
pub(crate) fn unusable_reason(found: Availability) -> Option<String> {
    match found {
        Availability::Usable => None,
        Availability::NoService(reason) => Some(reason),
        Availability::NoDefaultKeyring => Some("no default keyring".to_owned()),
        Availability::Locked => Some("default keyring is locked".to_owned()),
    }
}

/// 单测进程不改存文件，也不换构造器：单测各自用内存钥匙串或临时目录，不能碰真实数据根。
#[cfg(target_os = "linux")]
fn choose() -> CredentialBackend {
    if cfg!(test) {
        return CredentialBackend::System;
    }
    if !crate::tui_bridge::headless_requested() {
        tracing::info!(
            backend = "system",
            "凭据存放处：系统钥匙串（图形版，不探测）"
        );
        return use_system();
    }
    // 坐在本机桌面前：有显示器、又不是 SSH 登录（`ssh -X` 也带 `DISPLAY`，但解锁框不在这个人面前）。
    let desktop = crate::host::environment::gui_session();
    let started = Instant::now();
    let found = if desktop {
        super::availability::probe()
    } else {
        super::availability::probe_running_only()
    };
    let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let tier = tier(&found);
    let to_files = files_wanted(desktop, &found);
    // 不在本机桌面前的纯终端宿主：记下能不能在终端里解锁钥匙串（Q-323 甲，见 `terminal_unlock`）。
    if to_files && !desktop && crate::host::role::is_terminal_host() {
        terminal_unlock::note_startup(&found);
    }
    let reason = unusable_reason(found).unwrap_or_default();
    tracing::info!(
        tier,
        desktop,
        reason = reason.as_str(),
        elapsed_ms,
        backend = if to_files { "file" } else { "system" },
        "无窗口宿主探测系统钥匙串（不在本机桌面前时只问在跑的服务，不按需拉起）"
    );
    if to_files {
        use_files(&reason)
    } else {
        use_system()
    }
}

/// macOS：不探测，永远是系统钥匙串。
#[cfg(not(any(target_os = "linux", windows)))]
fn choose() -> CredentialBackend {
    CredentialBackend::System
}

#[cfg(target_os = "linux")]
fn use_files(reason: &str) -> CredentialBackend {
    let path = credentials_dir();
    let builder = MirrorBuilder::new(Primary::File, path.clone());
    keyring::set_default_credential_builder(Box::new(builder));
    tracing::warn!(
        path = %path.display(),
        reason,
        "系统钥匙串此刻不能用，凭据保存在 {}（钥匙串里已有的凭据在它能用时照样读得到）",
        path.display()
    );
    tracing::info!("凭据文件不加密，卸载不会删除；要清除就退出登录，或删除上面这个目录");
    CredentialBackend::File { path }
}

/// 存钥匙串，凭据目录里以前存下的照样读得到（见 `mirror`）。
#[cfg(target_os = "linux")]
fn use_system() -> CredentialBackend {
    let builder = MirrorBuilder::new(Primary::System, credentials_dir());
    keyring::set_default_credential_builder(Box::new(builder));
    CredentialBackend::System
}
