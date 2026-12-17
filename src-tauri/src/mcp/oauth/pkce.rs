//! PKCE（RFC 7636，只用 S256）与 `state` 随机串。值不进日志：`Debug` 打码。

use super::super::constants_oauth::{OAUTH_STATE_BYTES, PKCE_VERIFIER_BYTES};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use sha2::{Digest, Sha256};

/// 一次授权用的 code_verifier 与对应的 S256 code_challenge。
pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

impl Pkce {
    pub fn generate() -> Self {
        let verifier = random_token(PKCE_VERIFIER_BYTES);
        let challenge = challenge_of(&verifier);
        Self {
            verifier,
            challenge,
        }
    }
}

impl std::fmt::Debug for Pkce {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Pkce(<redacted>)")
    }
}

/// `BASE64URL(SHA256(ASCII(verifier)))`，无填充。
pub fn challenge_of(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// 密码学随机串（base64url，无填充）。
pub fn random_token(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

pub fn new_state() -> String {
    random_token(OAUTH_STATE_BYTES)
}

/// 常量时间比较回调里的 `state`（长度不同直接不等）。
pub fn state_matches(expected: &str, got: &str) -> bool {
    let (a, b) = (expected.as_bytes(), got.as_bytes());
    if a.len() != b.len() || a.is_empty() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 7636 附录 B 的测试向量。
    #[test]
    fn s256_matches_rfc7636_vector() {
        assert_eq!(
            challenge_of("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn verifier_is_rfc_compliant_and_unique() {
        let a = Pkce::generate();
        let b = Pkce::generate();
        assert_ne!(a.verifier, b.verifier);
        // 43..=128 个 unreserved 字符。
        assert!((43..=128).contains(&a.verifier.len()));
        assert!(a
            .verifier
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._~".contains(&c)));
        assert_eq!(a.challenge, challenge_of(&a.verifier));
        assert_eq!(format!("{a:?}"), "Pkce(<redacted>)");
    }

    #[test]
    fn state_check_is_exact() {
        let state = new_state();
        assert!(state.len() >= 43);
        assert!(state_matches(&state, &state.clone()));
        assert!(!state_matches(&state, &state[1..]));
        assert!(!state_matches(&state, &format!("{state}x")));
        let mut flipped = state.clone().into_bytes();
        flipped[0] ^= 1;
        assert!(!state_matches(&state, &String::from_utf8(flipped).unwrap()));
        assert!(!state_matches("", ""));
        assert_ne!(new_state(), new_state());
    }
}
