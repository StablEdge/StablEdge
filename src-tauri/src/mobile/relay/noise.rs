//! Noise_IK_25519_ChaChaPoly_SHA256 响应方（relay-service.md §5，对齐 mock_desktop.py）。
//!
//! 只手写 Noise 状态机；X25519 用 curve25519-dalek，AEAD 用 ring 的 ChaCha20-Poly1305，
//! HMAC / SHA-256 用 hmac + sha2。桌面永远是响应方：
//!
//! ```text
//! <- s
//! ...
//! -> e, es, s, ss
//! <- e, ee, se
//! ```
use curve25519_dalek::montgomery::MontgomeryPoint;
use hmac::{Hmac, Mac};
use rand::RngCore;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, CHACHA20_POLY1305};
use sha2::{Digest, Sha256};

use super::constants::{
    NOISE_DH_LEN, NOISE_HASH_LEN, NOISE_KEY_LEN, NOISE_MAX_MESSAGE, NOISE_NONCE_COUNTER_OFFSET,
    NOISE_NONCE_LEN, NOISE_PROTOCOL, NOISE_TAG_LEN, PROLOGUE_PREFIX,
};

pub type Key32 = [u8; NOISE_KEY_LEN];

/// msg1 = e(32) ‖ enc(s)(32+16) ‖ enc(payload)(≥16)。
const MSG1_STATIC_END: usize = NOISE_DH_LEN + NOISE_DH_LEN + NOISE_TAG_LEN;
const MSG1_MIN_LEN: usize = MSG1_STATIC_END + NOISE_TAG_LEN;
const HKDF_FIRST: u8 = 0x01;
const HKDF_SECOND: u8 = 0x02;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum NoiseError {
    #[error("noise message too short")]
    TooShort,
    #[error("noise message too long")]
    TooLong,
    #[error("noise decrypt failed")]
    Decrypt,
    #[error("noise nonce exhausted")]
    NonceExhausted,
    #[error("noise dh produced low-order point")]
    LowOrderPoint,
    #[error("noise state misuse")]
    State,
}

/// prologue = "stabledge-relay/v1|" + rv_id（§5.1），两端不一致握手直接失败。
pub fn prologue(rv_id: &str) -> Vec<u8> {
    format!("{PROLOGUE_PREFIX}{rv_id}").into_bytes()
}

pub fn random_key() -> Key32 {
    let mut key = [0u8; NOISE_KEY_LEN];
    rand::rngs::OsRng.fill_bytes(&mut key);
    key
}

pub fn public_key(private: &Key32) -> Key32 {
    MontgomeryPoint::mul_base_clamped(*private).to_bytes()
}

fn dh(private: &Key32, public: &Key32) -> Result<Key32, NoiseError> {
    let shared = MontgomeryPoint(*public).mul_clamped(*private).to_bytes();
    // 对端给低阶点时共享密钥全 0，和 cryptography 的拒绝行为保持一致。
    if shared.iter().all(|b| *b == 0) {
        return Err(NoiseError::LowOrderPoint);
    }
    Ok(shared)
}

pub(crate) fn hmac256(key: &[u8], parts: &[&[u8]]) -> Key32 {
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(key) else {
        unreachable!("HMAC accepts keys of any length");
    };
    for part in parts {
        mac.update(part);
    }
    let mut out = [0u8; NOISE_HASH_LEN];
    out.copy_from_slice(&mac.finalize().into_bytes());
    out
}

fn sha256(parts: &[&[u8]]) -> Key32 {
    let mut digest = Sha256::new();
    for part in parts {
        digest.update(part);
    }
    let mut out = [0u8; NOISE_HASH_LEN];
    out.copy_from_slice(&digest.finalize());
    out
}

/// Noise 规范 §4.3 的 HKDF（两路输出）。
fn hkdf2(chaining_key: &Key32, ikm: &[u8]) -> (Key32, Key32) {
    let temp = hmac256(chaining_key, &[ikm]);
    let first = hmac256(&temp, &[&[HKDF_FIRST][..]]);
    let second = hmac256(&temp, &[&first[..], &[HKDF_SECOND][..]]);
    (first, second)
}

pub struct CipherState {
    key: Option<LessSafeKey>,
    counter: u64,
}

impl CipherState {
    fn empty() -> Self {
        Self {
            key: None,
            counter: 0,
        }
    }

    fn with_key(key: &Key32) -> Result<Self, NoiseError> {
        let unbound = UnboundKey::new(&CHACHA20_POLY1305, key).map_err(|_| NoiseError::State)?;
        Ok(Self {
            key: Some(LessSafeKey::new(unbound)),
            counter: 0,
        })
    }

    fn next_nonce(&mut self) -> Result<Nonce, NoiseError> {
        // 2^64-1 由 Noise 规范保留，不能用。
        if self.counter == u64::MAX {
            return Err(NoiseError::NonceExhausted);
        }
        let mut nonce = [0u8; NOISE_NONCE_LEN];
        nonce[NOISE_NONCE_COUNTER_OFFSET..].copy_from_slice(&self.counter.to_le_bytes());
        self.counter += 1;
        Ok(Nonce::assume_unique_for_key(nonce))
    }

    pub fn encrypt_with_ad(&mut self, ad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, NoiseError> {
        if self.key.is_none() {
            return Ok(plaintext.to_vec());
        }
        if plaintext.len() + NOISE_TAG_LEN > NOISE_MAX_MESSAGE {
            return Err(NoiseError::TooLong);
        }
        let nonce = self.next_nonce()?;
        let key = self.key.as_ref().ok_or(NoiseError::State)?;
        let mut buf = plaintext.to_vec();
        key.seal_in_place_append_tag(nonce, Aad::from(ad), &mut buf)
            .map_err(|_| NoiseError::State)?;
        Ok(buf)
    }

    pub fn decrypt_with_ad(&mut self, ad: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, NoiseError> {
        if self.key.is_none() {
            return Ok(ciphertext.to_vec());
        }
        if ciphertext.len() < NOISE_TAG_LEN {
            return Err(NoiseError::TooShort);
        }
        if ciphertext.len() > NOISE_MAX_MESSAGE {
            return Err(NoiseError::TooLong);
        }
        // 解密失败不推进计数：对端重发同一条仍可解，与 mock 一致。
        let counter = self.counter;
        let nonce = self.next_nonce()?;
        let key = self.key.as_ref().ok_or(NoiseError::State)?;
        let mut buf = ciphertext.to_vec();
        let Ok(plain) = key.open_in_place(nonce, Aad::from(ad), &mut buf) else {
            self.counter = counter;
            return Err(NoiseError::Decrypt);
        };
        let len = plain.len();
        buf.truncate(len);
        Ok(buf)
    }
}

struct SymmetricState {
    h: Key32,
    ck: Key32,
    cs: CipherState,
}

impl SymmetricState {
    fn new() -> Self {
        let mut h = [0u8; NOISE_HASH_LEN];
        h[..NOISE_PROTOCOL.len()].copy_from_slice(NOISE_PROTOCOL);
        Self {
            h,
            ck: h,
            cs: CipherState::empty(),
        }
    }

    fn mix_key(&mut self, ikm: &[u8]) -> Result<(), NoiseError> {
        let (ck, temp_k) = hkdf2(&self.ck, ikm);
        self.ck = ck;
        self.cs = CipherState::with_key(&temp_k)?;
        Ok(())
    }

    fn mix_hash(&mut self, data: &[u8]) {
        self.h = sha256(&[&self.h[..], data]);
    }

    fn encrypt_and_hash(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, NoiseError> {
        let h = self.h;
        let ct = self.cs.encrypt_with_ad(&h, plaintext)?;
        self.mix_hash(&ct);
        Ok(ct)
    }

    fn decrypt_and_hash(&mut self, ciphertext: &[u8]) -> Result<Vec<u8>, NoiseError> {
        let h = self.h;
        let pt = self.cs.decrypt_with_ad(&h, ciphertext)?;
        self.mix_hash(ciphertext);
        Ok(pt)
    }

    /// 返回 (c1, c2)：发起方用 c1 发送，响应方用 c2 发送。
    fn split(&self) -> Result<(CipherState, CipherState), NoiseError> {
        let (k1, k2) = hkdf2(&self.ck, &[]);
        Ok((CipherState::with_key(&k1)?, CipherState::with_key(&k2)?))
    }
}

/// 握手完成后的传输态。
pub struct Transport {
    pub send: CipherState,
    pub recv: CipherState,
    /// 握手哈希 h，鉴权通道绑定用 "noise:" + b64u(h)。
    pub handshake_hash: Key32,
    /// 手机静态公钥，d: 会话要和设备账本比对。
    pub remote_static: Key32,
}

pub struct Responder {
    s_priv: Key32,
    e_priv: Option<Key32>,
    re: Option<Key32>,
    rs: Option<Key32>,
    sym: SymmetricState,
}

fn take_key(bytes: &[u8]) -> Result<Key32, NoiseError> {
    bytes.try_into().map_err(|_| NoiseError::TooShort)
}

impl Responder {
    pub fn new(static_private: Key32, prologue: &[u8]) -> Self {
        let mut sym = SymmetricState::new();
        sym.mix_hash(prologue);
        sym.mix_hash(&public_key(&static_private));
        Self {
            s_priv: static_private,
            e_priv: None,
            re: None,
            rs: None,
            sym,
        }
    }

    /// 测试向量要固定临时私钥；运行时一律在写 msg2 时现生成。
    #[cfg(test)]
    pub fn with_ephemeral(mut self, ephemeral_private: Key32) -> Self {
        self.e_priv = Some(ephemeral_private);
        self
    }

    /// 读 msg1，返回其明文载荷；成功后 `remote_static()`（仅测试）可用。
    pub fn read_message_1(&mut self, msg: &[u8]) -> Result<Vec<u8>, NoiseError> {
        if self.re.is_some() {
            return Err(NoiseError::State);
        }
        if msg.len() < MSG1_MIN_LEN {
            return Err(NoiseError::TooShort);
        }
        if msg.len() > NOISE_MAX_MESSAGE {
            return Err(NoiseError::TooLong);
        }
        let re = take_key(&msg[..NOISE_DH_LEN])?;
        self.sym.mix_hash(&re);
        self.sym.mix_key(&dh(&self.s_priv, &re)?)?;
        let rs = take_key(
            &self
                .sym
                .decrypt_and_hash(&msg[NOISE_DH_LEN..MSG1_STATIC_END])?,
        )?;
        self.sym.mix_key(&dh(&self.s_priv, &rs)?)?;
        let payload = self.sym.decrypt_and_hash(&msg[MSG1_STATIC_END..])?;
        self.re = Some(re);
        self.rs = Some(rs);
        Ok(payload)
    }

    #[cfg(test)]
    pub fn remote_static(&self) -> Option<Key32> {
        self.rs
    }

    /// 写 msg2 并完成握手。
    pub fn write_message_2(mut self, payload: &[u8]) -> Result<(Vec<u8>, Transport), NoiseError> {
        let (Some(re), Some(rs)) = (self.re, self.rs) else {
            return Err(NoiseError::State);
        };
        let e_priv = self.e_priv.unwrap_or_else(random_key);
        let e_pub = public_key(&e_priv);
        self.sym.mix_hash(&e_pub);
        self.sym.mix_key(&dh(&e_priv, &re)?)?;
        self.sym.mix_key(&dh(&e_priv, &rs)?)?;
        let mut out = e_pub.to_vec();
        out.extend(self.sym.encrypt_and_hash(payload)?);
        let (c1, c2) = self.sym.split()?;
        let transport = Transport {
            send: c2,
            recv: c1,
            handshake_hash: self.sym.h,
            remote_static: rs,
        };
        Ok((out, transport))
    }
}

#[cfg(test)]
#[path = "noise_tests.rs"]
pub(crate) mod tests;
