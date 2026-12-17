//! `/secure/shell/execute` 的密钥注入：校验执行形态、取值注入子进程、实时缓冲与最终输出打码。

use super::{Masker, SecretEnvStore, SecretValue};
use crate::security::error::SecurityError;
use crate::security::exec::OneshotOutput;
use crate::security::exec_live::LiveSink;
use crate::security::keyring::ApiKeyStore;
use crate::state::AccountScopeSnapshot;
use std::sync::Arc;

pub const LOCAL_ONESHOT_ONLY: &str =
    "SECRET_ENV_LOCAL_ONESHOT_ONLY: secret_env 只支持 oneshot 命令（本地或 SSH 远端）；\
persistent 会话不注入密钥";

/// persistent 会话不注入：常驻 shell 会把值留在会话环境里，后续每条命令都能读到。
/// SSH 远端 oneshot 放行，主机授权与白名单由 [`super::remote::authorize`] 把关。
pub fn check_mode(names: &[String], _remote: bool, oneshot: bool) -> Result<(), SecurityError> {
    if !names.is_empty() && !oneshot {
        return Err(SecurityError::Validation(LOCAL_ONESHOT_ONLY.into()));
    }
    Ok(())
}

/// 一条命令的注入结果；没有需要打码的值时各方法都是空操作。
pub struct Injection {
    masker: Option<Arc<Masker>>,
}

impl Injection {
    /// 取出 `names` 的值，连同已取好的 `extra`（代码托管令牌等）一起注入 `cmd`；
    /// 任一变量不可用则整条命令拒绝执行。
    pub fn prepare(
        keyring: &ApiKeyStore,
        scope: &AccountScopeSnapshot,
        names: &[String],
        extra: Vec<SecretValue>,
        cmd: &mut tokio::process::Command,
    ) -> Result<Self, SecurityError> {
        let mut secrets = extra;
        if !names.is_empty() {
            secrets.extend(SecretEnvStore::new(keyring, scope)?.resolve(names)?);
        }
        if secrets.is_empty() {
            return Ok(Self { masker: None });
        }
        cmd.envs(secrets.iter().map(|s| (s.name.as_str(), s.value.as_str())));
        let masker = Masker::new(&secrets);
        Ok(Self {
            masker: (!masker.is_empty()).then(|| Arc::new(masker)),
        })
    }

    pub fn live(&self, sink: Option<LiveSink>) -> Option<LiveSink> {
        match &self.masker {
            Some(masker) => sink.map(|sink| sink.with_masker(masker.clone())),
            None => sink,
        }
    }

    /// 对全量输出打码。调用方须在截断与落盘之前调用，截断点不会切出密钥前缀，
    /// terminal_log 里也不会留下明文。
    pub fn finish(&self, out: &mut OneshotOutput) {
        if let Some(masker) = &self.masker {
            out.stdout = masker.apply(&out.stdout);
            out.stderr = masker.apply(&out.stderr);
        }
    }
}
