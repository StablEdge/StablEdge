//! 保管箱密码学：AES-256-GCM 单字段密文（`base64(nonce(12B) || ciphertext)`）与
//! 强随机密码生成。主密钥由调用方从 OS keyring 取得，本模块不碰 keyring。

use super::store::StoreError;
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use rand::RngCore;

/// GCM nonce 固定 12 字节（NIST 推荐长度），与 `aes_gcm::Aes256Gcm` 的
/// `NonceSize` 对齐。
const NONCE_LEN: usize = 12;

/// 加密：`base64(nonce(12B) || ciphertext)`，单字段落库，避免拆两列后需要
/// 保证"更新时二者原子同步"的额外心智负担。
pub fn encrypt_password(cipher: &Aes256Gcm, plaintext: &str) -> Result<String, StoreError> {
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| StoreError::Crypto(format!("加密密码失败: {e}")))?;
    let mut combined = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    combined.extend_from_slice(&nonce_bytes);
    combined.extend_from_slice(&ciphertext);
    Ok(base64::engine::general_purpose::STANDARD.encode(combined))
}

pub fn decrypt_password(cipher: &Aes256Gcm, encoded: &str) -> Result<String, StoreError> {
    let combined = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|e| StoreError::Crypto(format!("解码密文失败: {e}")))?;
    if combined.len() <= NONCE_LEN {
        return Err(StoreError::Crypto("密文长度异常".into()));
    }
    let (nonce_bytes, ciphertext) = combined.split_at(NONCE_LEN);
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|e| StoreError::Crypto(format!("解密密码失败: {e}")))?;
    String::from_utf8(plaintext)
        .map_err(|e| StoreError::Crypto(format!("密文解码为 UTF-8 失败: {e}")))
}

/// 生成强随机密码：20 位，保证含大写 / 小写 / 数字 / 符号各至少一个。
/// 字符集剔除了易混淆的 `I l O 0 1`。
pub fn generate_strong_password() -> String {
    const UPPER: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ";
    const LOWER: &[u8] = b"abcdefghijkmnopqrstuvwxyz";
    const DIGIT: &[u8] = b"23456789";
    const SYMBOL: &[u8] = b"!@#$%^&*-_=+";
    const LEN: usize = 20;
    let all: Vec<u8> = [UPPER, LOWER, DIGIT, SYMBOL].concat();
    let mut rng = rand::rngs::OsRng;
    let pick = |set: &[u8], rng: &mut rand::rngs::OsRng| {
        set[(rng.next_u32() as usize) % set.len()] as char
    };
    let mut chars: Vec<char> = vec![
        pick(UPPER, &mut rng),
        pick(LOWER, &mut rng),
        pick(DIGIT, &mut rng),
        pick(SYMBOL, &mut rng),
    ];
    while chars.len() < LEN {
        chars.push(pick(&all, &mut rng));
    }
    // Fisher–Yates 打乱，避免前四位类别固定。
    for i in (1..chars.len()).rev() {
        let j = (rng.next_u32() as usize) % (i + 1);
        chars.swap(i, j);
    }
    chars.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::KeyInit;
    use aes_gcm::Key;

    fn cipher() -> Aes256Gcm {
        let mut key = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut key);
        Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key))
    }

    #[test]
    fn encrypt_decrypt_round_trips() {
        let c = cipher();
        let encoded = encrypt_password(&c, "hunter2").unwrap();
        assert_ne!(encoded, "hunter2");
        assert_eq!(decrypt_password(&c, &encoded).unwrap(), "hunter2");
    }

    #[test]
    fn same_plaintext_encrypts_to_different_ciphertext_each_time() {
        // Nonce 随机：两次加密同一明文密文必须不同，防止密文被当作明文指纹比对。
        let c = cipher();
        let a = encrypt_password(&c, "same-password").unwrap();
        let b = encrypt_password(&c, "same-password").unwrap();
        assert_ne!(a, b);
    }

    #[test]
    fn decrypt_rejects_tampered_ciphertext() {
        let c = cipher();
        let mut encoded = encrypt_password(&c, "hunter2").unwrap();
        encoded.push('A');
        assert!(decrypt_password(&c, &encoded).is_err());
    }

    #[test]
    fn generated_password_is_strong() {
        let pw = generate_strong_password();
        assert_eq!(pw.chars().count(), 20);
        assert!(pw.chars().any(|c| c.is_ascii_uppercase()));
        assert!(pw.chars().any(|c| c.is_ascii_lowercase()));
        assert!(pw.chars().any(|c| c.is_ascii_digit()));
        assert!(pw.chars().any(|c| !c.is_ascii_alphanumeric()));
        assert_ne!(pw, generate_strong_password());
    }
}
