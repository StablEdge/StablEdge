//! 重连的挑战应答（docs/手机随行配对方案.md §4.3）。
//!
//! `mac = HMAC-SHA256(device_secret, nonce ‖ cert_fp)`。证书指纹绑进 MAC：中间人即使骗过了
//! 手机的证书校验，换成自己的证书后算出来的 MAC 也对不上，无法把应答转发给真桌面。
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::Sha256;

pub const SECRET_BYTES: usize = 32;
pub const NONCE_BYTES: usize = 32;

/// 随机字节，base64url 无填充。
pub fn random_b64(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn mac_for(secret_b64: &str, nonce_b64: &str, fingerprint: &str) -> Option<Hmac<Sha256>> {
    let secret = URL_SAFE_NO_PAD.decode(secret_b64).ok()?;
    let nonce = URL_SAFE_NO_PAD.decode(nonce_b64).ok()?;
    let mut mac = Hmac::<Sha256>::new_from_slice(&secret).ok()?;
    mac.update(&nonce);
    mac.update(fingerprint.as_bytes());
    Some(mac)
}

/// 手机端的算法，桌面只在测试里用。
#[cfg(test)]
pub fn compute(secret_b64: &str, nonce_b64: &str, fingerprint: &str) -> Option<String> {
    mac_for(secret_b64, nonce_b64, fingerprint)
        .map(|mac| URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes()))
}

/// 常量时间校验。
pub fn verify(secret_b64: &str, nonce_b64: &str, fingerprint: &str, presented_b64: &str) -> bool {
    let Ok(presented) = URL_SAFE_NO_PAD.decode(presented_b64) else {
        return false;
    };
    mac_for(secret_b64, nonce_b64, fingerprint)
        .is_some_and(|mac| mac.verify_slice(&presented).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_right_secret_verifies() {
        let secret = random_b64(SECRET_BYTES);
        let nonce = random_b64(NONCE_BYTES);
        let mac = compute(&secret, &nonce, "fp").expect("mac");
        assert!(verify(&secret, &nonce, "fp", &mac));
    }

    #[test]
    fn wrong_secret_nonce_or_fingerprint_fail() {
        let secret = random_b64(SECRET_BYTES);
        let nonce = random_b64(NONCE_BYTES);
        let mac = compute(&secret, &nonce, "fp").expect("mac");
        assert!(!verify(&random_b64(SECRET_BYTES), &nonce, "fp", &mac));
        // 换了 nonce：录下来的旧应答不能重放。
        assert!(!verify(&secret, &random_b64(NONCE_BYTES), "fp", &mac));
        // 换了证书：中间人转发不过去。
        assert!(!verify(&secret, &nonce, "other-fp", &mac));
        assert!(!verify(&secret, &nonce, "fp", "not base64!"));
    }
}
