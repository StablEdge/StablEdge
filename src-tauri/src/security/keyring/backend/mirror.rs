//! 钥匙串和凭据文件互相接得上（只在 Linux）。用户 12-02 定：有钥匙串就存钥匙串，没有才存文件；
//! 从文件换到钥匙串、从钥匙串换到文件，两个方向都不能要求重新登录。
//!
//! 存放处仍由 `backend` 在启动时定一次（[`Primary`]）；这里把两边接成同一个 `keyring` 条目，
//! 所有经 `keyring::Entry::new` 的调用方（会话、API Key、代码托管凭据……）不用各自处理：
//! - **存钥匙串**（`Primary::System`）：凭据目录里有这一条时以文件为准。文件只会在「存文件」的
//!   进程里被单独改过，钥匙串那份可能已经旧了（会话令牌会轮换）；读到后抄进钥匙串再交出去。
//!   文件里没有就照旧读钥匙串。写：先写钥匙串，文件里原本有这一条就一起改。删：两边都删。
//!   抄进钥匙串之后**不删**文件那份：同一台机器一会儿在桌面、一会儿 SSH 进来（钥匙串锁着、改存
//!   文件）是常见用法，删了下次 SSH 进来又要重新登录。文件只在曾经改存过文件时才有，退出登录时删。
//!   凭据目录读不了（属主、权限不对等）时当作没有，记一行 warn，不挡钥匙串。
//! - **存文件**（`Primary::File`）：读文件；文件里没有、而钥匙串此刻能用（只问在跑的服务，不拉起、
//!   不解锁，见 [`keyring_usable_now`]）时，从钥匙串读出来抄进文件再交出去。写只写文件。删：先删
//!   文件，钥匙串能用时也删；不能用时钥匙串那份留着（服务端已撤销这份会话，桌面下次用它会被要求
//!   重新登录）。钥匙串锁着或没在跑时读不到它里面的东西：纯终端宿主可以在终端里输钥匙串密码
//!   解开（GNOME 钥匙串，见 `terminal_unlock`，Q-323 甲），解开后马上重问；别的只能重新登录。
//! - 存钥匙串但钥匙串锁着时，`guarded` 在开条目之前就按「锁着」拦下（走原来的解锁流程），
//!   解锁之后才会读到这里，文件那份那时再接上。
//!
//! 删除：任一边报了「没有这一条」以外的错就报错（留着的那份会在下次读时把会话又接回来）；
//! 两边都没有才报 `NoEntry`。日志只带原因，不带条目名和凭据。

use std::any::Any;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use keyring::credential::{
    Credential, CredentialApi, CredentialBuilder, CredentialBuilderApi, CredentialPersistence,
};
use keyring::Error;

use super::super::availability::{probe_running_only, Availability};
use super::file_credential::FileCredentialBuilder;

/// 「存文件」的进程问过钥匙串不能用之后，这么久之内不再问（读不到的条目很多，每条都问会拖慢启动）。
const RECHECK_AFTER: Duration = Duration::from_secs(60);
static LAST_UNUSABLE: Mutex<Option<Instant>> = Mutex::new(None);

/// 本进程以哪一边为准（启动时定，见 `backend`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Primary {
    System,
    File,
}

/// 两边接起来的凭据构造器；系统一侧是 Secret Service，文件一侧是凭据目录。
pub(crate) struct MirrorBuilder {
    primary: Primary,
    file: FileCredentialBuilder,
    system: Box<CredentialBuilder>,
}

impl MirrorBuilder {
    pub(crate) fn new(primary: Primary, dir: PathBuf) -> Self {
        Self {
            primary,
            file: FileCredentialBuilder::new(dir),
            system: keyring::secret_service::default_credential_builder(),
        }
    }
}

impl CredentialBuilderApi for MirrorBuilder {
    /// 两边各开一个条目；只拼名字，不碰总线也不碰文件。
    fn build(
        &self,
        target: Option<&str>,
        service: &str,
        user: &str,
    ) -> keyring::Result<Box<Credential>> {
        let file = self.file.build(target, service, user)?;
        let system = self.system.build(target, service, user)?;
        Ok(Box::new(Mirrored::new(
            self.primary,
            file,
            system,
            keyring_usable_now,
        )))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn persistence(&self) -> CredentialPersistence {
        CredentialPersistence::UntilDelete
    }
}

/// 一个条目的两份。`system_usable` 只在「存文件」时用（单测换成固定值）。
pub(crate) struct Mirrored {
    primary: Primary,
    file: Box<Credential>,
    system: Box<Credential>,
    system_usable: fn() -> bool,
}

impl Mirrored {
    pub(crate) fn new(
        primary: Primary,
        file: Box<Credential>,
        system: Box<Credential>,
        system_usable: fn() -> bool,
    ) -> Self {
        Self {
            primary,
            file,
            system,
            system_usable,
        }
    }

    /// 「存钥匙串」一侧看文件那份：没有或读不了都当作没有。
    fn file_copy(&self) -> Option<Vec<u8>> {
        match self.file.get_secret() {
            Ok(secret) => Some(secret),
            Err(Error::NoEntry) => None,
            Err(error) => {
                tracing::warn!(error = %error, "凭据文件读不了，这一条只用钥匙串");
                None
            }
        }
    }
}

/// 抄到另一边失败不挡这次读写，记一行。
fn note_copy_failure(what: &str, outcome: keyring::Result<()>) {
    if let Err(error) = outcome {
        tracing::warn!(error = %error, "{what}");
    }
}

/// 删除结果合在一起：有一边报了「没有这一条」以外的错就报它；有一边删掉了就算删成。
pub(crate) fn merge_deletes(results: [Option<keyring::Result<()>>; 2]) -> keyring::Result<()> {
    let mut deleted = false;
    for outcome in results.into_iter().flatten() {
        match outcome {
            Ok(()) => deleted = true,
            Err(Error::NoEntry) => {}
            Err(error) => return Err(error),
        }
    }
    if deleted {
        Ok(())
    } else {
        Err(Error::NoEntry)
    }
}

impl CredentialApi for Mirrored {
    fn get_secret(&self) -> keyring::Result<Vec<u8>> {
        match self.primary {
            Primary::System => {
                let Some(secret) = self.file_copy() else {
                    return self.system.get_secret();
                };
                if self.system.get_secret().ok().as_deref() != Some(secret.as_slice()) {
                    let copied = self.system.set_secret(&secret);
                    note_copy_failure("凭据文件里的这一条没能抄进钥匙串", copied);
                }
                Ok(secret)
            }
            Primary::File => match self.file.get_secret() {
                Err(Error::NoEntry) if (self.system_usable)() => {
                    let secret = self.system.get_secret()?;
                    let copied = self.file.set_secret(&secret);
                    note_copy_failure("钥匙串里的这一条没能抄进凭据文件", copied);
                    Ok(secret)
                }
                other => other,
            },
        }
    }

    fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
        match self.primary {
            Primary::System => {
                self.system.set_secret(secret)?;
                if self.file_copy().is_some() {
                    let synced = self.file.set_secret(secret);
                    note_copy_failure("钥匙串已改，凭据文件里的那份没能跟着改", synced);
                }
                Ok(())
            }
            Primary::File => self.file.set_secret(secret),
        }
    }

    fn delete_credential(&self) -> keyring::Result<()> {
        match self.primary {
            Primary::System => merge_deletes([
                Some(self.system.delete_credential()),
                Some(self.file.delete_credential()),
            ]),
            Primary::File => {
                let file = self.file.delete_credential();
                let system = (self.system_usable)().then(|| self.system.delete_credential());
                merge_deletes([Some(file), system])
            }
        }
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    /// 不打条目名和内容。
    fn debug_fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MirroredCredential")
            .field("primary", &self.primary)
            .finish_non_exhaustive()
    }
}

/// 「存文件」的进程里，钥匙串此刻能不能用（只问在跑的服务，不拉起、不解锁，不会弹框）。
/// 不能用时 [`RECHECK_AFTER`] 之内不再问。
fn keyring_usable_now() -> bool {
    let mut last = LAST_UNUSABLE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if last.is_some_and(|at| at.elapsed() < RECHECK_AFTER) {
        return false;
    }
    let usable = probe_running_only() == Availability::Usable;
    *last = (!usable).then(Instant::now);
    usable
}

/// 钥匙串刚解开：忘掉「不能用」的记录，下一次读不到的条目马上重问，不等 [`RECHECK_AFTER`]。
pub(crate) fn forget_unusable() {
    *LAST_UNUSABLE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
}

#[cfg(test)]
#[path = "mirror_tests.rs"]
mod tests;
