//! v3 短配对码（docs/手机随行-B1短配对码-iOS实现.md §1；字段表以手机回复 `手机回复-配对码缩短.md` 为准）。
//!
//! ```text
//! m=lan：stabledge-companion://pair?v=3&m=lan&h=<hosts>&p=<port>&f=<fp16>&t=<tok16>
//! m=rly：stabledge-companion://pair?v=3&m=rly[&h=<hosts>&p=<port>]&f=<fp16>&t=<tok16>&e=<exp>
//!                                            &r=<relay>&i=<rv_id>&j=<pair_ticket_mac>&k=<noise_pub>
//! ```
//!
//! 开了中转就出 `m=rly`（有局域网地址时一并带 `h/p`，手机直连和中转同时拨），否则出 `m=lan`。
//! 都不带 `a/n`：电脑名和 app_id 由 `pair.pending.computer` 下发，完整指纹由
//! `pair.accepted.computer.fingerprint` 下发。`f`、`t` 是指纹、令牌的前 16 字节**单独**做
//! base64url（22 字符），不是 43 字符的字符串前缀。`m=lan` 不带 `e`（手机以桌面为准）；`m=rly`
//! 必须带 `e`，配对票据是 `pair.<e>.<j>`。v2 码（`payload.rs`）一字不改，面板留着给旧 App。
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

use super::payload::{RelayFields, SCHEME};
use super::token::SHORT_PREFIX_BYTES;

pub const SHORT_VERSION: u32 = 3;
pub const MODE_LAN: &str = "lan";
pub const MODE_RLY: &str = "rly";
/// 认 v3 短码的最低 App 营业版本（不带构建号）。用户 12-09 定：iOS 与安卓都对齐到 1.1。
pub const SHORT_MIN_APP: &str = "1.1";
/// `r` 编号表，手机内置同一张：只能加新编号，已发出的编号不改指向。表里没有的中转写完整地址。
pub const RELAY_CODES: &[(&str, &str)] = &[("1", "https://relay.example.com")];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShortRelay {
    /// `r`：编号或完整 https 地址，见 [`relay_code`]。
    pub relay: String,
    pub rv_id: String,
    pub ticket_mac: String,
    /// `k`：桌面 Noise 静态公钥，和 v2 码同值。
    pub noise_key: String,
}

impl ShortRelay {
    pub fn of(fields: &RelayFields, noise_key: &str) -> Self {
        Self {
            relay: relay_code(&fields.url),
            rv_id: fields.rv_id.clone(),
            ticket_mac: fields.ticket_mac.clone(),
            noise_key: noise_key.to_owned(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShortPayload {
    pub hosts: Vec<String>,
    pub port: u16,
    /// 证书指纹前 16 字节的 base64url（22 字符）。
    pub fingerprint16: String,
    /// 令牌前 16 字节的 base64url（22 字符），即 `IssuedToken::short_token`。
    pub token16: String,
    pub expires_at: i64,
    /// 有就出 `m=rly`。
    pub relay: Option<ShortRelay>,
}

impl ShortPayload {
    /// 既没有局域网地址又没有中转，或指纹不是 32 字节时不出短码。
    pub fn new(
        hosts: &[String],
        port: u16,
        fingerprint: &str,
        token16: &str,
        expires_at: i64,
        relay: Option<ShortRelay>,
    ) -> Option<Self> {
        if hosts.is_empty() && relay.is_none() {
            return None;
        }
        Some(Self {
            hosts: hosts.to_vec(),
            port,
            fingerprint16: prefix16(fingerprint)?,
            token16: token16.to_owned(),
            expires_at,
            relay,
        })
    }

    pub fn mode(&self) -> &'static str {
        if self.relay.is_some() {
            MODE_RLY
        } else {
            MODE_LAN
        }
    }

    pub fn to_uri(&self) -> String {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query
            .append_pair("v", &SHORT_VERSION.to_string())
            .append_pair("m", self.mode());
        if !self.hosts.is_empty() {
            query
                .append_pair("h", &self.hosts.join(","))
                .append_pair("p", &self.port.to_string());
        }
        query
            .append_pair("f", &self.fingerprint16)
            .append_pair("t", &self.token16);
        if let Some(relay) = &self.relay {
            query
                .append_pair("e", &self.expires_at.to_string())
                .append_pair("r", &relay.relay)
                .append_pair("i", &relay.rv_id)
                .append_pair("j", &relay.ticket_mac)
                .append_pair("k", &relay.noise_key);
        }
        format!("{SCHEME}://pair?{}", query.finish())
    }
}

/// 中转地址 → `r`：编号表里有就写编号（忽略末尾的 `/`），否则原样写完整地址。
pub fn relay_code(url: &str) -> String {
    let normalized = url.trim_end_matches('/');
    RELAY_CODES
        .iter()
        .find(|(_, known)| *known == normalized)
        .map_or_else(|| url.to_owned(), |(code, _)| (*code).to_owned())
}

/// 43 字符的完整值（32 字节）→ 前 16 字节单独编码。解不开或长度不对返回 `None`。
pub fn prefix16(full: &str) -> Option<String> {
    let bytes = URL_SAFE_NO_PAD.decode(full).ok()?;
    (bytes.len() == 2 * SHORT_PREFIX_BYTES)
        .then(|| URL_SAFE_NO_PAD.encode(&bytes[..SHORT_PREFIX_BYTES]))
}

#[cfg(test)]
#[path = "payload_short_tests.rs"]
mod tests;
