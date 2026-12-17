//! 通知端到端加密（relay-service.md §3.2–3.5）：中转只见密文与 kind，标题与摘要只有手机 NSE 能解。
//!
//! notify_key 不存储：每次用 `device_secret` 现场 HKDF 派生，用完即丢（§3.3）。
use rand::RngCore;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, CHACHA20_POLY1305};
use serde::Serialize;

use super::noise::{hmac256, Key32};
use super::push_constants::{
    COLLAPSE_ID_LEN, ENVELOPE_VERSION, HKDF_FIRST_BLOCK, HKDF_INFO_PREFIX, HKDF_SALT,
    NOTICE_ID_BYTES, NOTIFY_AAD_PREFIX, NOTIFY_AAD_SEPARATOR, NOTIFY_NONCE_LEN,
    NOTIFY_PLAINTEXT_MAX, PLAINTEXT_PAD_BLOCK, PLAINTEXT_PAD_BYTE, PLAINTEXT_VERSION,
};
use super::push_kind::PushKind;
use super::sign::{b64u, decode_key};

/// 标题与摘要的字符上限（§3.4，与 push.rs 的 APNs 直连同值）。
pub const TITLE_MAX_CHARS: usize = 60;
pub const BODY_MAX_CHARS: usize = 120;
const ELLIPSIS: char = '…';

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CryptoError {
    #[error("device secret is not 32 bytes of base64url")]
    BadSecret,
    /// 截完 `b` 与 `t` 仍超 2048 字节（多半是超长 conversation_id）。
    #[error("notice plaintext too large")]
    TooLarge,
    #[error("aead seal failed")]
    Seal,
}

/// 一条要发给手机的通知（尚未截短）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notice {
    pub kind: PushKind,
    pub title: String,
    pub body: String,
    pub conversation_id: Option<String>,
    /// 只在 approval / question 时写进明文 `n`。
    pub need_id: Option<String>,
    /// 收件类条目 id（D9）：只在 todo_new / channel_peer 时写进明文 `x`，手机据此定位到那一条。
    pub item_id: Option<String>,
    /// 合并组（D9 收件类，同电脑通知的 tag）：不进明文，只用来派生 send 的 `collapse`（[`collapse_id`]），
    /// 同组后一条在手机上覆盖前一条。
    pub group: Option<String>,
    /// 发送方形态的 identifier（Me 才带，总对齐稿 v0.3 §14.7）；老手机忽略多余字段。
    pub app_id: Option<String>,
}

#[derive(Serialize)]
struct Plaintext<'a> {
    v: u8,
    id: &'a str,
    k: &'a str,
    t: String,
    b: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    c: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    th: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    n: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<&'a str>,
    ts: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    app_id: Option<&'a str>,
}

/// `HKDF-SHA256(IKM = device_secret, salt, info = 前缀 ‖ device_id, L = 32)`。
/// L 恰为一个 SHA-256 块，Expand 只需 `T(1) = HMAC(PRK, info ‖ 0x01)`。
pub fn notify_key(device_secret: &Key32, device_id: &str) -> Key32 {
    let prk = hmac256(HKDF_SALT, &[device_secret.as_slice()]);
    let info = format!("{HKDF_INFO_PREFIX}{device_id}");
    hmac256(&prk, &[info.as_bytes(), &[HKDF_FIRST_BLOCK][..]])
}

/// send 的 `collapse`：`HMAC-SHA256(notify_key, 合并组)` 的 base64url 前 [`COLLAPSE_ID_LEN`] 字符。
/// 按设备密钥派生：同一组在不同手机上不同值，中转与 Apple 看不出是哪个对话或哪个人。
/// 设备密钥解不开时 `None`（这条照常发，只是不合并）。
pub fn collapse_id(device_id: &str, device_secret: &str, group: &str) -> Option<String> {
    let secret = decode_key(device_secret)?;
    let mac = hmac256(&notify_key(&secret, device_id), &[group.as_bytes()]);
    Some(b64u(&mac).chars().take(COLLAPSE_ID_LEN).collect())
}

pub fn aad(kind: PushKind, push_id: &str) -> String {
    format!(
        "{NOTIFY_AAD_PREFIX}{}{NOTIFY_AAD_SEPARATOR}{push_id}",
        kind.as_str()
    )
}

/// 压空白、按字符截断；截断时末位换成省略号，总长不超过 `limit`。
pub fn clip(text: &str, limit: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= limit {
        return flat;
    }
    let mut out: String = flat.chars().take(limit.saturating_sub(1)).collect();
    out.push(ELLIPSIS);
    out
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.filter(|v| !v.is_empty())
}

/// 紧凑 JSON 明文，超 2048 字节先截 `b` 再截 `t`（§3.5），再用空格补到 128 的倍数。
pub fn plaintext(notice: &Notice, notice_id: &str, ts_ms: i64) -> Result<Vec<u8>, CryptoError> {
    let conversation = non_empty(notice.conversation_id.as_deref());
    let need = non_empty(notice.need_id.as_deref()).filter(|_| notice.kind.carries_need());
    let item = non_empty(notice.item_id.as_deref()).filter(|_| notice.kind.carries_item());
    let mut title: Vec<char> = clip(&notice.title, TITLE_MAX_CHARS).chars().collect();
    let mut body: Vec<char> = clip(&notice.body, BODY_MAX_CHARS).chars().collect();
    loop {
        let plain = Plaintext {
            v: PLAINTEXT_VERSION,
            id: notice_id,
            k: notice.kind.as_str(),
            t: title.iter().collect(),
            b: body.iter().collect(),
            c: conversation,
            th: conversation,
            n: need,
            x: item,
            ts: ts_ms,
            app_id: non_empty(notice.app_id.as_deref()),
        };
        let bytes = serde_json::to_vec(&plain).map_err(|_| CryptoError::TooLarge)?;
        if bytes.len() <= NOTIFY_PLAINTEXT_MAX {
            return Ok(pad(bytes));
        }
        if body.pop().is_none() && title.pop().is_none() {
            return Err(CryptoError::TooLarge);
        }
    }
}

fn pad(mut bytes: Vec<u8>) -> Vec<u8> {
    let target = bytes.len().div_ceil(PLAINTEXT_PAD_BLOCK) * PLAINTEXT_PAD_BLOCK;
    bytes.resize(target.max(PLAINTEXT_PAD_BLOCK), PLAINTEXT_PAD_BYTE);
    bytes
}

/// `0x01 ‖ nonce ‖ ChaCha20-Poly1305(密文 ‖ tag)` 的 base64url。
pub fn seal(
    key: &Key32,
    nonce: [u8; NOTIFY_NONCE_LEN],
    aad: &str,
    padded: &[u8],
) -> Result<String, CryptoError> {
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, key).map_err(|_| CryptoError::Seal)?;
    let mut buf = padded.to_vec();
    LessSafeKey::new(unbound)
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(aad.as_bytes()),
            &mut buf,
        )
        .map_err(|_| CryptoError::Seal)?;
    let mut envelope = Vec::with_capacity(1 + NOTIFY_NONCE_LEN + buf.len());
    envelope.push(ENVELOPE_VERSION);
    envelope.extend_from_slice(&nonce);
    envelope.extend_from_slice(&buf);
    Ok(b64u(&envelope))
}

/// 现场派生密钥、随机 id 与 nonce，产出 send 的 `ciphertext` 字段。
pub fn encrypt_notice(
    device_id: &str,
    device_secret: &str,
    push_id: &str,
    notice: &Notice,
    ts_ms: i64,
) -> Result<String, CryptoError> {
    let secret = decode_key(device_secret).ok_or(CryptoError::BadSecret)?;
    let key = notify_key(&secret, device_id);
    let mut id = [0u8; NOTICE_ID_BYTES];
    let mut nonce = [0u8; NOTIFY_NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut id);
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let padded = plaintext(notice, &b64u(&id), ts_ms)?;
    seal(&key, nonce, &aad(notice.kind, push_id), &padded)
}

#[cfg(test)]
#[path = "notify_crypto_tests.rs"]
mod tests;
