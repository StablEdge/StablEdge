//! 受信设备凭证在 keyring 里的读写。条目名设计见 [`super::keys`]。
//!
//! 所有失败都只记日志（不带凭证原值、不带用户名）：凭证只是「被锁时还能试密码」的加分项，
//! keyring 不可用不能让登录本身失败。

use super::body::Issued;
use super::keys::{alias_key, normalize_login_name, token_key};
use super::{DEVICE_TRUST_REQUEST_SENTINEL, MAX_TOKEN_LEN};
use crate::security::error::SecurityError;
use crate::security::ApiKeyStore;
use serde::{Deserialize, Serialize};

/// 凭证存取所需的最小 keyring 操作。生产实现是 [`ApiKeyStore`]（服务名随数据根：正式 / dev / e2e
/// 各用各的），单测用 `ApiKeyStore::in_memory()`，不碰系统钥匙串。
pub trait TrustVault: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>, SecurityError>;
    fn set(&self, key: &str, value: &str) -> Result<(), SecurityError>;
    fn remove(&self, key: &str) -> Result<(), SecurityError>;
}

impl TrustVault for ApiKeyStore {
    fn get(&self, key: &str) -> Result<Option<String>, SecurityError> {
        self.read_raw(key)
    }

    fn set(&self, key: &str, value: &str) -> Result<(), SecurityError> {
        self.write_raw(key, value)
    }

    fn remove(&self, key: &str) -> Result<(), SecurityError> {
        self.delete_raw(key)
    }
}

/// keyring 里一张凭证的整份记录。到期时间只作诊断：本机时钟可能不准，过没过期以 UB 为准。
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTrust {
    token: String,
    #[serde(default)]
    expires_at: Option<String>,
}

/// 请求时用来定位凭证的账号标识。
#[derive(Debug, Clone, Copy)]
pub enum AccountRef<'a> {
    /// 登录前只有用户输入的登录名，经别名条目找 user_uuid。
    LoginName(&'a str),
    /// 改密 / 登出时已知 user_uuid。
    UserUuid(&'a str),
}

/// 凭证能否放进请求头并写进 keyring：非空、不超长、只含可见 ASCII。
pub fn is_acceptable_token(token: &str) -> bool {
    !token.is_empty() && token.len() <= MAX_TOKEN_LEN && token.bytes().all(|b| b.is_ascii_graphic())
}

fn resolve_user_uuid(
    vault: &dyn TrustVault,
    origin: &str,
    account: AccountRef<'_>,
) -> Option<String> {
    match account {
        AccountRef::UserUuid(uuid) => Some(uuid.trim().to_string()).filter(|u| !u.is_empty()),
        AccountRef::LoginName(name) => {
            let normalized = normalize_login_name(name)?;
            match vault.get(&alias_key(origin, &normalized)) {
                Ok(found) => found.filter(|u| !u.trim().is_empty()),
                Err(error) => {
                    tracing::warn!(%error, "device trust: alias lookup failed, sending without");
                    None
                }
            }
        }
    }
}

fn load_token(vault: &dyn TrustVault, origin: &str, user_uuid: &str) -> Option<String> {
    let raw = match vault.get(&token_key(origin, user_uuid)) {
        Ok(raw) => raw?,
        Err(error) => {
            tracing::warn!(%error, "device trust: keyring read failed, sending without credential");
            return None;
        }
    };
    serde_json::from_str::<StoredTrust>(&raw)
        .ok()
        .map(|stored| stored.token)
        .filter(|token| is_acceptable_token(token))
}

/// `X-Device-Trust` 的取值：本机有该账号的凭证就是凭证原值，否则固定为 `request`。
pub fn header_value(
    vault: &dyn TrustVault,
    origin: &str,
    account: Option<AccountRef<'_>>,
) -> String {
    account
        .and_then(|account| resolve_user_uuid(vault, origin, account))
        .and_then(|uuid| load_token(vault, origin, &uuid))
        .unwrap_or_else(|| DEVICE_TRUST_REQUEST_SENTINEL.to_string())
}

/// 用新下发的凭证覆盖该账号的旧值，并把登录名别名指向这个账号。返回是否写入成功。
pub fn remember(
    vault: &dyn TrustVault,
    origin: &str,
    user_uuid: &str,
    login_names: &[&str],
    issued: Issued,
) -> bool {
    let user_uuid = user_uuid.trim();
    if user_uuid.is_empty() || !is_acceptable_token(&issued.token) {
        tracing::warn!("device trust: issued credential not stored (missing account or malformed)");
        return false;
    }
    let record = StoredTrust {
        token: issued.token,
        expires_at: issued.expires_at,
    };
    let Ok(serialized) = serde_json::to_string(&record) else {
        return false;
    };
    if let Err(error) = vault.set(&token_key(origin, user_uuid), &serialized) {
        tracing::warn!(%error, "device trust: keyring write failed, credential not stored");
        return false;
    }
    for name in login_names
        .iter()
        .filter_map(|name| normalize_login_name(name))
    {
        if let Err(error) = vault.set(&alias_key(origin, &name), user_uuid) {
            tracing::warn!(%error, "device trust: alias write failed");
        }
    }
    tracing::info!("device trust: credential stored");
    true
}

/// 删掉该账号在本机的凭证（全部登出后 UB 已吊销它）。别名留着无害：指向的凭证已不存在。
pub fn forget(vault: &dyn TrustVault, origin: &str, user_uuid: &str) {
    let user_uuid = user_uuid.trim();
    if user_uuid.is_empty() {
        return;
    }
    match vault.remove(&token_key(origin, user_uuid)) {
        Ok(()) => tracing::info!("device trust: credential removed after logout of all devices"),
        Err(error) => tracing::warn!(%error, "device trust: keyring delete failed"),
    }
}
