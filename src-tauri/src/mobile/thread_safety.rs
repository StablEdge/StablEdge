//! 手机设置安全档：校验、签名原文、nonce 表、公钥确认（docs/mode/手机安全档契约.md §3～§5、§7.5～§7.7）。
//!
//! 四个上行帧 `thread.safety.challenge` / `set` / `get` / `global_set` 不在
//! [`super::protocol::BUSINESS_TYPES`] 里，由 [`super::thread_safety_flow`] 在宿主处理完、直接回执，
//! 不经前端；状态写入只调 `crate::thread_safety::write`。本文件只放不碰 IO 的部分，便于单测。
//!
//! binding 只从会话传进来（`run_session` 算一次），这里不区分局域网 / 中转。
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1};
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

use super::auth;
use super::protocol::types;

// ── 常量（契约 §7 常量表；TS 侧同名常量同值） ─────────────────────
pub const SAFETY_NONCE_BYTES: usize = auth::NONCE_BYTES;
pub const SAFETY_NONCE_TTL: Duration = Duration::from_secs(60);
pub const MAX_PENDING_NONCES_PER_DEVICE: usize = 4;
pub const SAFETY_KEY_CONFIRM_TIMEOUT: Duration = Duration::from_secs(60);
pub const SAFETY_KEY_REJECT_COOLDOWN: Duration = Duration::from_secs(5 * 60);
pub const SAFETY_SIGNATURE_PREFIX: &str = "stabledge.thread_safety.v1";
pub const SAFETY_GLOBAL_SIGNATURE_PREFIX: &str = "stabledge.thread_safety.global.v1";
pub const SAFETY_GLOBAL_SCOPE: &str = "global";
pub const SAFETY_AUDIT_MAX_ROWS: usize = 2000;

/// P-256 SEC1 非压缩公钥长度。
const PUBLIC_KEY_BYTES: usize = 65;

/// wire 上的错误码与拒绝原因，集中在 [`super::safety_codes`]。
pub use super::safety_codes::{self as code, REASON_UNRESTRICTED};

pub use crate::thread_safety::Level;

/// 宿主直接处理的四个上行帧。
pub fn is_host_frame(kind: &str) -> bool {
    matches!(
        kind,
        types::THREAD_SAFETY_CHALLENGE
            | types::THREAD_SAFETY_SET
            | types::THREAD_SAFETY_GET
            | types::THREAD_SAFETY_GLOBAL_SET
    )
}

pub fn valid_conversation_id(conv: &str) -> bool {
    crate::thread_safety::valid_thread_id(conv)
}

/// 非空且是 base64url 无填充。
pub fn is_b64url(value: &str) -> bool {
    !value.is_empty() && URL_SAFE_NO_PAD.decode(value).is_ok()
}

/// 签名原文（§5.1）：`前缀\n设备\n对话\n档位\nnonce\nbinding`，末尾无换行。
pub fn signed_message(
    device: &str,
    conv: &str,
    level: Level,
    nonce: &str,
    binding: &str,
) -> String {
    format!(
        "{SAFETY_SIGNATURE_PREFIX}\n{device}\n{conv}\n{}\n{nonce}\n{binding}",
        level.as_str()
    )
}

/// 全局放宽的签名原文（§5.5）：`前缀\n设备\ndesktop_id\nglobal\n档位\nnonce\nbinding`。
pub fn signed_global_message(
    device: &str,
    desktop_id: &str,
    level: Level,
    nonce: &str,
    binding: &str,
) -> String {
    format!(
        "{SAFETY_GLOBAL_SIGNATURE_PREFIX}\n{device}\n{desktop_id}\n{SAFETY_GLOBAL_SCOPE}\n{}\n{nonce}\n{binding}",
        level.as_str()
    )
}

/// 公钥：P-256 SEC1 非压缩点（0x04 开头 65 字节），base64url 无填充。
pub fn valid_public_key(b64: &str) -> bool {
    URL_SAFE_NO_PAD
        .decode(b64)
        .is_ok_and(|bytes| bytes.len() == PUBLIC_KEY_BYTES && bytes[0] == 0x04)
}

/// ECDSA P-256 + SHA-256，DER 签名，base64url 无填充；不强制 low-s。
pub fn verify_signature(public_key_b64: &str, message: &str, signature_b64: &str) -> bool {
    let (Ok(key), Ok(signature)) = (
        URL_SAFE_NO_PAD.decode(public_key_b64),
        URL_SAFE_NO_PAD.decode(signature_b64),
    ) else {
        return false;
    };
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, key)
        .verify(message.as_bytes(), &signature)
        .is_ok()
}

/// 公钥指纹（§4.1）：SHA-256 前 8 字节，大写十六进制 4 字符一组，如 `D12F B2A6 953F 71CA`。
pub fn key_fingerprint(public_key_b64: &str) -> String {
    let bytes = URL_SAFE_NO_PAD.decode(public_key_b64).unwrap_or_default();
    let digest = Sha256::digest(&bytes);
    digest[..8]
        .chunks(2)
        .map(|pair| format!("{:02X}{:02X}", pair[0], pair[1]))
        .collect::<Vec<_>>()
        .join(" ")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeyCheck {
    /// 已登记，用它验签。
    Known(String),
    /// 没登记且出示了格式正确的公钥：要桌面确认。
    Register(String),
}

/// §4.3 公钥表。
pub fn check_key(stored: Option<&str>, presented: Option<&str>) -> Result<KeyCheck, &'static str> {
    match (stored, presented) {
        (Some(stored), Some(presented)) if stored != presented => Err(code::KEY_MISMATCH),
        (Some(stored), _) => Ok(KeyCheck::Known(stored.to_owned())),
        (None, Some(presented)) if valid_public_key(presented) => {
            Ok(KeyCheck::Register(presented.to_owned()))
        }
        (None, Some(_)) => Err(code::BAD_REQUEST),
        (None, None) => Err(code::KEY_REQUIRED),
    }
}

// ── nonce 表 ──────────────────────────────────────────────

/// nonce 绑定的范围：设备 + 作用域 + 对话（全局为空串）+ 档位 + 本连接（§3.3）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NonceScope {
    pub device_id: String,
    /// true = `scope="global"`。
    pub global: bool,
    pub conversation_id: String,
    pub level: Level,
    pub conn_id: u64,
}

#[derive(Debug, Clone)]
struct Nonce {
    scope: NonceScope,
    issued_at: i64,
    expires_at: i64,
}

#[derive(Default)]
pub struct Nonces(HashMap<String, Nonce>);

impl Nonces {
    /// 签发一个 nonce；顺手清掉过期的，每台设备超过上限时淘汰最旧的。返回 (nonce, 过期时刻毫秒)。
    pub fn issue(&mut self, scope: NonceScope, now: i64) -> (String, i64) {
        self.0.retain(|_, n| n.expires_at > now);
        let mine = |n: &Nonce| n.scope.device_id == scope.device_id;
        while self.0.values().filter(|n| mine(n)).count() >= MAX_PENDING_NONCES_PER_DEVICE {
            let oldest = self
                .0
                .iter()
                .filter(|(_, n)| mine(n))
                .min_by_key(|(_, n)| n.issued_at)
                .map(|(key, _)| key.clone());
            match oldest {
                Some(key) => self.0.remove(&key),
                None => break,
            };
        }
        let nonce = auth::random_b64(SAFETY_NONCE_BYTES);
        let expires_at = now + SAFETY_NONCE_TTL.as_millis() as i64;
        self.0.insert(
            nonce.clone(),
            Nonce {
                scope,
                issued_at: now,
                expires_at,
            },
        );
        (nonce, expires_at)
    }

    /// 取出并删除：不论成败都作废，录下来的请求不能重放。
    pub fn take(&mut self, nonce: &str, scope: &NonceScope, now: i64) -> bool {
        self.0
            .remove(nonce)
            .is_some_and(|n| n.expires_at > now && &n.scope == scope)
    }

    pub fn forget_device(&mut self, device: &str) {
        self.0.retain(|_, n| n.scope.device_id != device);
    }

    pub fn forget_conn(&mut self, conn_id: u64) {
        self.0.retain(|_, n| n.scope.conn_id != conn_id);
    }

    #[cfg(test)]
    pub fn len_for(&self, device: &str) -> usize {
        self.0
            .values()
            .filter(|n| n.scope.device_id == device)
            .count()
    }
}

// ── 公钥确认 ──────────────────────────────────────────────

#[derive(Default)]
pub struct KeyGate {
    /// request_id → (device_id, 决定)。每台设备同时只有一个。
    pending: HashMap<String, (String, oneshot::Sender<bool>)>,
    /// device_id → 冷却截止（毫秒）。
    cooldown: HashMap<String, i64>,
}

impl KeyGate {
    /// 开始一次确认；冷却期内或已有一个在等时拒绝（返回给手机的诊断信息）。
    pub fn begin(
        &mut self,
        device: &str,
        now: i64,
    ) -> Result<(String, oneshot::Receiver<bool>), &'static str> {
        self.cooldown.retain(|_, until| *until > now);
        if self.cooldown.contains_key(device) {
            return Err("key registration was rejected recently");
        }
        if self.pending.values().any(|(owner, _)| owner == device) {
            return Err("a key confirmation is already pending");
        }
        let request_id = uuid::Uuid::new_v4().to_string();
        let (decide, decision) = oneshot::channel();
        self.pending
            .insert(request_id.clone(), (device.to_owned(), decide));
        Ok((request_id, decision))
    }

    /// 桌面点了允许 / 拒绝。返回请求是否还在等。
    pub fn decide(&mut self, request_id: &str, allow: bool) -> bool {
        self.pending
            .remove(request_id)
            .is_some_and(|(_, sender)| sender.send(allow).is_ok())
    }

    pub fn finish(&mut self, request_id: &str) {
        self.pending.remove(request_id);
    }

    pub fn reject(&mut self, device: &str, now: i64) {
        let until = now + SAFETY_KEY_REJECT_COOLDOWN.as_millis() as i64;
        self.cooldown.insert(device.to_owned(), until);
    }

    /// 设备删除 / 开关关闭 / 清除密钥：等着的确认作废（发送端丢弃，等待方按拒绝收场）。
    pub fn drop_device(&mut self, device: &str) {
        self.pending.retain(|_, (owner, _)| owner != device);
        self.cooldown.remove(device);
    }
}

pub(super) static NONCES: LazyLock<Mutex<Nonces>> = LazyLock::new(Mutex::default);
pub(super) static KEY_GATE: LazyLock<Mutex<KeyGate>> = LazyLock::new(Mutex::default);

pub(super) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// 设备删除、开关关闭、清除密钥：作废这台手机未用的 nonce 与等确认的公钥登记。
pub(super) fn forget_device(device: &str) {
    lock(&NONCES).forget_device(device);
    lock(&KEY_GATE).drop_device(device);
}

/// 会话断开：这个连接签出的 nonce 一并作废。
pub(super) fn forget_conn(conn_id: u64) {
    lock(&NONCES).forget_conn(conn_id);
}

#[cfg(test)]
#[path = "thread_safety_tests.rs"]
mod tests;
