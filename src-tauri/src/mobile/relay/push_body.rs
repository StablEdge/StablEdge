//! 中转推送的请求体（relay-service.md §2.2、§2.3）：签名与发送共用这份原始字节（[`super::push_send`]）。
use serde::Serialize;

use super::push_kind::PushKind;

#[derive(Serialize)]
struct SendBody<'a> {
    push_id: &'a str,
    kind: &'a str,
    ciphertext: &'a str,
    ts: i64,
    nonce: &'a str,
    /// 可选合并标识（D9）；没有时不出现，请求体与旧向量逐字节一致。
    #[serde(skip_serializing_if = "Option::is_none")]
    collapse: Option<&'a str>,
}

#[derive(Serialize)]
struct RevokeBody<'a> {
    push_id: &'a str,
    ts: i64,
    nonce: &'a str,
    reason: &'a str,
}

/// 一条 send 的内容：kind、密文与可选的合并标识（[`super::notify_crypto::collapse_id`]）。
#[derive(Debug, Clone, Copy)]
pub struct SendContent<'a> {
    pub kind: PushKind,
    pub ciphertext: &'a str,
    pub collapse: Option<&'a str>,
}

/// send 请求体原始字节：字段顺序固定（push_id、kind、ciphertext、ts、nonce，有合并标识时再加
/// collapse），与向量逐字节一致。
pub fn send_body(push_id: &str, content: SendContent<'_>, ts: i64, nonce: &str) -> Vec<u8> {
    let body = SendBody {
        push_id,
        kind: content.kind.as_str(),
        ciphertext: content.ciphertext,
        ts,
        nonce,
        collapse: content.collapse,
    };
    serde_json::to_vec(&body).unwrap_or_default()
}

/// revoke 请求体原始字节：push_id、ts、nonce、reason。
pub fn revoke_body(push_id: &str, ts: i64, nonce: &str, reason: &str) -> Vec<u8> {
    let body = RevokeBody {
        push_id,
        ts,
        nonce,
        reason,
    };
    serde_json::to_vec(&body).unwrap_or_default()
}
