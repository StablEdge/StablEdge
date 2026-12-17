//! Windows：本登录会话没有凭据集时改存文件（Windows 线的探测，合并两线时从 `backend.rs` 拆出）。
//!
//! 只有 `logon_probe` 探到 `ERROR_NO_SUCH_LOGON_SESSION`（SSH 密钥登录、WinRM 这类没有
//! 凭据集的网络登录会话）才改存文件；探到别的错误照旧用凭据管理器、照旧报错；交互式登录下除了
//! 那一次只读探测，什么都不变。
//!
//! 位置：`%LOCALAPPDATA%\<数据目录名>\credentials`（[`credentials_dir`]），不放会漫游的
//! `%APPDATA%`，免得明文凭据随漫游配置或文件夹重定向复制到文件服务器上。
//! **不迁回**：凭据管理器又能用了（比如改用桌面交互登录）也不把文件搬回去，两边各存各的；
//! 文件留到在无凭据集的会话里退出登录（删条目）或卸载时清掉。

use std::path::PathBuf;

use super::{file_credential, file_vault, CredentialBackend, CREDENTIALS_DIR_NAME};
use crate::storage::data_root::DataRoot;

/// 某个数据根下的凭据目录：`<本机应用目录>/credentials`。取不到系统本机数据目录时为 `None`。
/// 卸载清理（`uninstall::purge_credentials`）按系统数据根取同一个位置。
fn credentials_dir(root: &DataRoot) -> Option<PathBuf> {
    root.local_app_dir()
        .map(|dir| dir.join(CREDENTIALS_DIR_NAME))
}

/// 卸载清理用：删掉某个数据根下的整个凭据目录。返回删的是哪个目录；取不到本机应用目录时为
/// `Ok(None)`，目录本来就不在也算成功。
pub(crate) fn remove_credential_files(root: &DataRoot) -> std::io::Result<Option<PathBuf>> {
    let Some(dir) = credentials_dir(root) else {
        return Ok(None);
    };
    file_vault::remove_all(&dir)?;
    Ok(Some(dir))
}

/// 单测进程不探测，固定用系统凭据库的流程：单测各自用内存钥匙串或临时目录，不能把凭据写进
/// 真实数据目录，也不能让跑测试的会话有没有凭据集改变用例结果。
pub(super) fn choose() -> CredentialBackend {
    use super::logon_probe::{self, LogonCredentials};
    if cfg!(test) {
        return CredentialBackend::System;
    }
    match logon_probe::probe(crate::storage::data_root::keyring_service()) {
        LogonCredentials::Available => CredentialBackend::System,
        LogonCredentials::NoCredentialSet => use_files(),
        LogonCredentials::Unknown(code) => {
            tracing::warn!(code, "凭据管理器探测返回意外的错误码，照旧使用凭据管理器");
            CredentialBackend::System
        }
    }
}

/// 改存文件。取不到本机应用目录时（极少见）不退，照旧用凭据管理器，表现与今天相同。
fn use_files() -> CredentialBackend {
    use super::logon_probe::NO_CREDENTIAL_SET_REASON;
    let Some(path) = credentials_dir(crate::storage::data_root::current()) else {
        tracing::warn!(
            reason = NO_CREDENTIAL_SET_REASON,
            "未检测到可用的凭据管理器，但取不到本机应用目录，照旧使用凭据管理器"
        );
        return CredentialBackend::System;
    };
    let builder = file_credential::FileCredentialBuilder::new(path.clone());
    keyring::set_default_credential_builder(Box::new(builder));
    tracing::warn!(
        path = %path.display(),
        reason = NO_CREDENTIAL_SET_REASON,
        "未检测到可用的凭据管理器，凭据保存在 {}",
        path.display()
    );
    CredentialBackend::File { path }
}
