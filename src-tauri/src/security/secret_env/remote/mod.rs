//! 密钥环境变量用于 SSH 远端 oneshot 命令（0.4.5 §二十三）。
//!
//! 顺序固定，任何一步不过都不读钥匙串、不开通道：
//! 1. 变量名合法（本机规则 + [`constants::REMOTE_RESERVED_NAMES`]），且不是代码托管令牌；
//! 2. 主机已授权（[`hosts`]，按 profile 与当前 `user@host:port` 绑定），否则
//!    [`constants::HOST_NOT_GRANTED`]，sidecar 弹主机授权卡；
//! 3. 每个变量都在该主机白名单上，否则整条 [`constants::NOT_ALLOWED`]；
//! 4. 远端 shell 可识别（POSIX sh / Windows PowerShell），否则
//!    [`constants::SHELL_UNSUPPORTED`]；
//! 5. 取值、生成包装（[`wrap`]），经 exec 通道的 stdin 送达（[`channel`]）。

pub mod channel;
#[cfg(test)]
mod channel_tests;
pub mod constants;
pub mod hosts;
#[cfg(test)]
mod tests;
pub mod wrap;

use crate::remote::connection::RemoteSession;
use crate::remote::exec::REMOTE_OS_UNKNOWN;
use crate::remote::profile::SshProfileRecord;
use crate::security::error::SecurityError;
use constants as c;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use wrap::RemoteShell;

pub use hosts::RemoteHostGrant;

/// 送往远端的变量名：本机规则之外，再拒绝会改变包装或远端 shell 行为的名字。
pub fn check_remote_name(name: &str) -> Result<(), SecurityError> {
    super::validate_name(name)?;
    if c::REMOTE_RESERVED_NAMES.contains(&name) {
        return Err(SecurityError::Validation(format!(
            "SECRET_ENV_RESERVED_NAME: `{name}` 会改变远端 shell 的行为，不能送往远端"
        )));
    }
    Ok(())
}

/// 授权记录绑定的连接目标。
pub fn target_of(record: &SshProfileRecord) -> String {
    format!("{}@{}:{}", record.username, record.host, record.port)
}

fn host_not_granted(profile_id: &str, target: &str, names: &[String]) -> SecurityError {
    SecurityError::Validation(format!(
        "{}: 第一次把密钥送到这台主机前需要用户确认；{}{profile_id} {}{target} names={}",
        c::HOST_NOT_GRANTED,
        c::PROFILE_ID_TAG,
        c::HOST_TAG,
        names.join(",")
    ))
}

fn not_allowed(target: &str, names: &[&str], reason: &str) -> SecurityError {
    SecurityError::Validation(format!(
        "{}: {} 不能送往 {target}（{reason}），命令未执行",
        c::NOT_ALLOWED,
        names.join(", ")
    ))
}

/// 第 1~3 步：只看名字和授权记录，不读钥匙串。
pub fn authorize(
    user_root: &Path,
    profile_id: &str,
    target: &str,
    names: &[String],
) -> Result<(), SecurityError> {
    for name in names {
        check_remote_name(name)?;
    }
    let tokens: Vec<&str> = names
        .iter()
        .map(String::as_str)
        .filter(|name| crate::cicd::token_env::token_env(name).is_some())
        .collect();
    if !tokens.is_empty() {
        return Err(not_allowed(
            target,
            &tokens,
            "代码托管令牌只注入本机命令；需要时在远端自行登录",
        ));
    }
    let grant = hosts::find(user_root, profile_id, target)?
        .ok_or_else(|| host_not_granted(profile_id, target, names))?;
    let missing: Vec<&str> = names
        .iter()
        .map(String::as_str)
        .filter(|name| !grant.allowed.iter().any(|allowed| allowed == name))
        .collect();
    if !missing.is_empty() {
        return Err(not_allowed(
            target,
            &missing,
            "不在这台主机的白名单上；请用户在「设置 › 密钥环境变量 › 远端主机」里加入",
        ));
    }
    Ok(())
}

/// `uname -s` 的结果 → 包装种类；`None` 表示还要再探测 PowerShell。
pub fn shell_for_uname(os: &str) -> Option<RemoteShell> {
    let os = os.trim();
    if os.is_empty() || os == REMOTE_OS_UNKNOWN {
        return None;
    }
    let upper = os.to_ascii_uppercase();
    if c::WINDOWS_UNAME_PREFIXES
        .iter()
        .any(|prefix| upper.starts_with(prefix))
    {
        return Some(RemoteShell::PowerShell);
    }
    Some(RemoteShell::Posix)
}

/// PowerShell 探测输出 → 是否 Windows PowerShell。
pub fn is_powershell_probe(stdout: &[u8], exit_code: i32) -> bool {
    exit_code == 0
        && String::from_utf8_lossy(stdout)
            .lines()
            .next()
            .is_some_and(|line| line.trim() == c::POWERSHELL_PROBE_EXPECT)
}

fn unsupported(target: &str, os: &str) -> SecurityError {
    SecurityError::Validation(format!(
        "{}: 识别不出 {target} 的 shell（uname: {os}），只支持 POSIX sh 与 Windows PowerShell；\
         不会把密钥拼进命令明文，命令未执行",
        c::SHELL_UNSUPPORTED
    ))
}

fn shell_cache() -> &'static Mutex<HashMap<String, RemoteShell>> {
    static CACHE: OnceLock<Mutex<HashMap<String, RemoteShell>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 第 4 步：识别远端 shell。结果按连接目标缓存（同一 profile 改指向别处会重新探测）。
pub async fn detect_shell(
    session: &RemoteSession,
    target: &str,
) -> Result<RemoteShell, SecurityError> {
    if let Some(shell) = shell_cache()
        .lock()
        .ok()
        .and_then(|m| m.get(target).copied())
    {
        return Ok(shell);
    }
    let os = session.remote_os().await;
    let shell = match shell_for_uname(&os) {
        Some(shell) => shell,
        None => {
            let probe = tokio::time::timeout(
                std::time::Duration::from_secs(c::POWERSHELL_PROBE_TIMEOUT_SECS),
                crate::remote::exec::run(session, c::POWERSHELL_PROBE_COMMAND),
            )
            .await;
            match probe {
                Ok(Ok(out)) if is_powershell_probe(&out.stdout, out.exit_code) => {
                    RemoteShell::PowerShell
                }
                _ => return Err(unsupported(target, &os)),
            }
        }
    };
    if let Ok(mut cache) = shell_cache().lock() {
        cache.insert(target.to_owned(), shell);
    }
    Ok(shell)
}
