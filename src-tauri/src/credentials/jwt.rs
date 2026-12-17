//! JWT `exp` / `iat` 的最小解析。
//!
//! 宿主**不校验签名**——签名是服务端的职责，桌面端只需要知道"这份 token 还能
//! 用多久"，以便在过期前换取新的凭据租约。解析失败一律按"已过期"处理
//! （fail-closed）：宁可多刷一次，也不能拿着无法判断有效期的 token 去建流。

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

/// JWT 声明中我们关心的时间字段（秒级 Unix 时间戳）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TokenClaims {
    pub exp: i64,
    pub iat: Option<i64>,
}

/// 解析 JWT payload 的 `exp` / `iat`。
///
/// 返回 `None` 的情形（全部按"不可用"处理）：段数不为 3、payload 非法 base64url、
/// payload 非 JSON 对象、缺 `exp`、`exp` 不是整数。
pub fn parse_claims(token: &str) -> Option<TokenClaims> {
    let mut parts = token.split('.');
    let _header = parts.next()?;
    let payload = parts.next()?;
    let _signature = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    let decoded = URL_SAFE_NO_PAD.decode(payload).ok()?;
    let value = serde_json::from_slice::<serde_json::Value>(&decoded).ok()?;
    let exp = value.get("exp")?.as_i64()?;
    let iat = value.get("iat").and_then(serde_json::Value::as_i64);
    Some(TokenClaims { exp, iat })
}

/// token 距 `now` 的剩余寿命（秒），已过期时为 `0`。无法解析时同样返回 `0`。
pub fn remaining_secs(token: &str, now: i64) -> i64 {
    match parse_claims(token) {
        // `saturating_sub` 只在 i64 边界饱和，不会夹到 0——过期 token 会得到负数。
        Some(claims) => claims.exp.saturating_sub(now).max(0),
        None => 0,
    }
}

/// token 的 `exp`；无法解析时返回 `0`，使任何 TTL 比较都判定为过期。
pub fn expires_at(token: &str) -> i64 {
    parse_claims(token).map_or(0, |claims| claims.exp)
}

/// 当前 Unix 秒。
pub fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

/// token 的不可逆短指纹，用于日志关联"宿主推的是哪一份"与"sidecar 用的是哪一
/// 份"，而不泄露 token 本身。
pub fn fingerprint(token: &str) -> String {
    if token.is_empty() {
        return "-".to_string();
    }
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(token.as_bytes());
    format!("{:x}", digest)[..12].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_payload(json: &str) -> String {
        format!("h.{}.s", URL_SAFE_NO_PAD.encode(json.as_bytes()))
    }

    #[test]
    fn parses_exp_and_iat() {
        let token = encode_payload(r#"{"exp":1700000000,"iat":1699999000,"sub":"u"}"#);
        let claims = parse_claims(&token).expect("claims");
        assert_eq!(claims.exp, 1_700_000_000);
        assert_eq!(claims.iat, Some(1_699_999_000));
    }

    #[test]
    fn parses_exp_without_iat() {
        let token = encode_payload(r#"{"exp":42}"#);
        assert_eq!(parse_claims(&token).expect("claims").exp, 42);
        assert!(parse_claims(&token).expect("claims").iat.is_none());
    }

    #[test]
    fn malformed_tokens_are_treated_as_expired() {
        // 每一条都必须落到"剩余 0 秒"，绝不能被误判成"还很新鲜"。
        for token in [
            "",
            "not-a-jwt",
            "only.two",
            "a.b.c.d",
            "h.!!!not-base64!!!.s",
            &encode_payload("[]"),
            &encode_payload(r#"{"iat":1}"#),
            &encode_payload(r#"{"exp":"soon"}"#),
        ] {
            assert_eq!(remaining_secs(token, 0), 0, "token: {token}");
            assert_eq!(expires_at(token), 0, "token: {token}");
        }
    }

    #[test]
    fn remaining_secs_never_goes_negative() {
        let token = encode_payload(r#"{"exp":100}"#);
        assert_eq!(remaining_secs(&token, 40), 60);
        assert_eq!(remaining_secs(&token, 100), 0);
        assert_eq!(remaining_secs(&token, 5_000), 0);
    }

    #[test]
    fn fingerprint_is_stable_short_and_not_the_token() {
        let fp = fingerprint("secret-token-value");
        assert_eq!(fp.len(), 12);
        assert_eq!(fp, fingerprint("secret-token-value"));
        assert_ne!(fp, fingerprint("secret-token-valuf"));
        assert!(!fp.contains("secret"));
        assert_eq!(fingerprint(""), "-");
    }
}
