//! 把 [`Vault`] 接成 `keyring` 库的凭据后端（keyring 3.x 的 `CredentialBuilderApi` /
//! `CredentialApi`）。装上以后 `keyring::Entry::new(service, user)` 落到
//! `<凭据目录>/<服务名转义>/<user 的哈希>.json`；读写删的语义与系统钥匙串一致
//! （没有条目报 `NoEntry`，删两次第二次报 `NoEntry`）。

use std::any::Any;
use std::path::PathBuf;

use keyring::credential::{Credential, CredentialApi, CredentialBuilderApi, CredentialPersistence};

use super::file_vault::Vault;

/// 文件凭据后端的构造器；`dir` 是凭据目录。
#[derive(Debug)]
pub(crate) struct FileCredentialBuilder {
    dir: PathBuf,
}

impl FileCredentialBuilder {
    pub(crate) fn new(dir: PathBuf) -> Self {
        Self { dir }
    }
}

impl CredentialBuilderApi for FileCredentialBuilder {
    /// `target` 只有 Windows 后端用，这里忽略。条目名为空时拒绝，与系统后端一致。
    fn build(
        &self,
        _target: Option<&str>,
        service: &str,
        user: &str,
    ) -> keyring::Result<Box<Credential>> {
        if user.is_empty() {
            return Err(keyring::Error::Invalid("user".into(), "empty".into()));
        }
        let vault = Vault::open(&self.dir, service)?;
        Ok(Box::new(FileCredential {
            vault,
            user: user.to_owned(),
        }))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn persistence(&self) -> CredentialPersistence {
        CredentialPersistence::UntilDelete
    }
}

/// 文件里的一个条目。
pub(crate) struct FileCredential {
    vault: Vault,
    user: String,
}

impl CredentialApi for FileCredential {
    fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
        self.vault.set(&self.user, secret)
    }

    fn get_secret(&self) -> keyring::Result<Vec<u8>> {
        self.vault.get(&self.user)
    }

    fn delete_credential(&self) -> keyring::Result<()> {
        self.vault.delete(&self.user)
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    /// 只打服务目录，不打条目名和内容。
    fn debug_fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FileCredential")
            .field("dir", &self.vault.dir())
            .finish_non_exhaustive()
    }
}
