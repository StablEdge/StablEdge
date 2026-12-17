//! 本机插件打包签名密钥派生。
//!
//! 私钥 seed 只由 `security::keyring` 持有；发布者公钥不再作为用户侧
//! 导入、导出或信任能力暴露。

use ed25519_dalek::SigningKey;

pub fn signing_key(seed: [u8; 32]) -> SigningKey {
    SigningKey::from_bytes(&seed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signing_key_is_stable_for_seed() {
        let first = signing_key([7; 32]);
        let second = signing_key([7; 32]);
        assert_eq!(first.to_bytes(), second.to_bytes());
    }
}
