//! 手机随行的机密：证书私钥与各设备密钥，整份放进系统钥匙串的**一条**记录。
//!
//! 一条而不是每台设备一条：macOS 上未签名的内部构建每碰一个新钥匙串条目都可能弹一次授权，
//! 而且一条记录的读改写不会出现"设备删了、密钥还在"的半截状态。
use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecretBundle {
    /// 自签证书 DER（公开部分，放这里是为了和私钥一起换、一起丢）。base64url。
    #[serde(default)]
    pub cert_der: String,
    /// PKCS#8 私钥 DER。base64url。
    #[serde(default)]
    pub key_der: String,
    /// device_id → 设备密钥（base64url）。
    #[serde(default)]
    pub devices: BTreeMap<String, String>,
    /// APNs 推送密钥（用户从 Apple Developer 导入的 .p8），见 [`super::push`]。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apns: Option<super::push::ApnsKey>,
    /// 中转 Noise_IK 静态私钥（base64url 32 字节），公钥进二维码 `k`。
    // TODO(2026-10-31): relay-service.md §4.1 R15 要求它与 `relay` 是本机级；暂随账号存，见 relay_secrets.rs。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub noise_static_priv: String,
    /// 中转会合凭据（`POST /v1/rv/register` 的结果及注册时的中转地址）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay: Option<RelaySecrets>,
    /// device_id → 中转推送句柄的 `push_secret`（base64url 32 字节，relay-service.md §5.3 第 4 步）。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub push_secrets: BTreeMap<String, String>,
}

/// 中转地址换了就重新注册：rv_id 只在签发它的中转上有效。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelaySecrets {
    pub url: String,
    #[serde(flatten)]
    pub registration: super::relay::register::Registration,
}

pub trait SecretVault: Send + Sync {
    fn load(&self) -> Result<SecretBundle, String>;
    fn store(&self, bundle: &SecretBundle) -> Result<(), String>;
}

/// 系统钥匙串。条目名按账号作用域区分，换账号不会读到别人的设备。
pub struct KeyringVault {
    pub store: Arc<crate::security::ApiKeyStore>,
    pub key: String,
}

impl KeyringVault {
    pub fn for_scope(
        store: Arc<crate::security::ApiKeyStore>,
        scope: &crate::state::AccountScopeSnapshot,
    ) -> Self {
        Self {
            store,
            key: format!(
                "{}:{}:mobile_companion",
                scope.storage_tenant_key, scope.storage_user_key
            ),
        }
    }
}

impl SecretVault for KeyringVault {
    fn load(&self) -> Result<SecretBundle, String> {
        match self
            .store
            .read_mobile_companion(&self.key)
            .map_err(|error| error.to_string())?
        {
            Some(raw) => serde_json::from_str(&raw).map_err(|error| error.to_string()),
            None => Ok(SecretBundle::default()),
        }
    }

    fn store(&self, bundle: &SecretBundle) -> Result<(), String> {
        let raw = serde_json::to_string(bundle).map_err(|error| error.to_string())?;
        self.store
            .write_mobile_companion(&self.key, &raw)
            .map_err(|error| error.to_string())
    }
}
