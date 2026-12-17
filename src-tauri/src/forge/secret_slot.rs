//! 账号 Keyring 槽位的内容格式（`forge|<user_hash>|<账号键>`，一个账号一个槽位）。
//!
//! - 手填令牌、从 GitHub CLI 导入、不带刷新令牌的设备码令牌：槽位里是令牌原文（与旧版本一致）；
//! - 设备码令牌带 `refresh_token`（OAuth App 开了「Expire user access tokens」）：槽位里是 JSON
//!   信封，access / refresh / 过期时间一起写，一次 `set_password` 完成，不会出现两者不一致。
//!
//! 平台令牌不会以 `{` 开头，读的时候按「是否能解析成带 [`OAUTH_SLOT_KIND`] 的信封」区分，
//! 旧账号的原文槽位不用迁移。本模块的类型都不实现 `Debug` / `Serialize` 到外部，避免令牌进日志。

use serde::{Deserialize, Serialize};

/// 信封类型标记（也是格式版本）。
pub const OAUTH_SLOT_KIND: &str = "forge_oauth_v1";

/// 带刷新令牌的 OAuth 令牌组。时间都是 Unix 秒。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OAuthSecret {
    pub kind: String,
    pub access_token: String,
    pub refresh_token: String,
    /// access token 到期时间。
    pub expires_at: i64,
    /// refresh token 到期时间（平台不给时为 `None`）。
    #[serde(default)]
    pub refresh_expires_at: Option<i64>,
    /// 签发这组令牌的 OAuth App（刷新时要用同一个 client_id）。
    pub client_id: String,
}

impl std::fmt::Debug for OAuthSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OAuthSecret")
            .field("expires_at", &self.expires_at)
            .field("refresh_expires_at", &self.refresh_expires_at)
            .finish_non_exhaustive()
    }
}

/// 槽位内容。
#[derive(Clone, PartialEq, Eq)]
pub enum SlotSecret {
    /// 令牌原文（永久令牌，或平台没给刷新令牌）。
    Plain(String),
    /// 可刷新的 OAuth 令牌组。
    OAuth(OAuthSecret),
}

impl std::fmt::Debug for SlotSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Plain(_) => f.write_str("Plain(..)"),
            Self::OAuth(secret) => secret.fmt(f),
        }
    }
}

impl SlotSecret {
    /// 调平台 API 用的令牌。
    pub fn access_token(&self) -> &str {
        match self {
            Self::Plain(token) => token,
            Self::OAuth(secret) => &secret.access_token,
        }
    }
}

/// 解析槽位原文；不是信封就按令牌原文处理。
pub fn decode(raw: &str) -> SlotSecret {
    if raw.trim_start().starts_with('{') {
        if let Ok(secret) = serde_json::from_str::<OAuthSecret>(raw) {
            if secret.kind == OAUTH_SLOT_KIND {
                return SlotSecret::OAuth(secret);
            }
        }
    }
    SlotSecret::Plain(raw.to_string())
}

/// 编码为槽位原文。
pub fn encode(secret: &SlotSecret) -> String {
    match secret {
        SlotSecret::Plain(token) => token.clone(),
        // 只有字符串与整数字段，序列化不会失败；万一失败退回空串，读取时按「令牌缺失」处理。
        SlotSecret::OAuth(secret) => serde_json::to_string(secret).unwrap_or_default(),
    }
}
