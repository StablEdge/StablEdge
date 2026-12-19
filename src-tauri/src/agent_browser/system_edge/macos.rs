//! [`super`] 的 macOS 实现（保护清单 §85）：钥匙串密钥 + PBKDF2 + AES-128-CBC。
//!
//! 与 Windows 的差别只在「数据目录」与「怎么拿密钥、怎么解一条值」，其余（选 profile、复制库、
//! 读行、过滤主机、去 SHA256(host) 前缀）全部复用 [`super`]：
//! - 数据目录：`~/Library/Application Support/Microsoft Edge`（同样有 `Local State` 与
//!   `<profile>/Cookies` 或 `<profile>/Network/Cookies`）；
//! - 密钥：登录钥匙串里的通用密码，服务名「Microsoft Edge Safe Storage」、账户「Microsoft Edge」
//!   （Chromium `keychain_password_mac.cc` 的 Edge 品牌值）。该条目的 ACL 只放行 Edge 自己，
//!   本进程读取时系统会**弹钥匙串授权框**，用户点「允许 / 始终允许」才拿得到；点「拒绝」即读取失败；
//! - 派生：`PBKDF2-HMAC-SHA1(密码, "saltysalt", 1003 次, 16 字节)`；
//! - 解密：`v10` 前缀后为 `AES-128-CBC(IV = 16 个空格, PKCS#7)`。mac 版 Chromium 没有 `v11` /
//!   `v20`（应用绑定加密只在 Windows），其它前缀一律跳过计数。
//!
//! 加解密直接调系统 CommonCrypto（`libSystem` 自带，不新增 crate）。读钥匙串用已有的 `keyring`
//! （apple-native）里的 `MacCredential`，显式指定登录钥匙串，不受默认凭据后端的影响。
//! 只有真的要解密（库里有覆盖目标主机的加密 Cookie）时才读钥匙串；[`super::probe`] 只看库、不碰钥匙串。

use super::{EdgeCookieError, HASH_PREFIX_LEN};
use std::ffi::{c_char, c_int, c_void};
use std::path::PathBuf;

const SAFE_STORAGE_SERVICE: &str = "Microsoft Edge Safe Storage";
const SAFE_STORAGE_ACCOUNT: &str = "Microsoft Edge";
const PBKDF2_SALT: &[u8] = b"saltysalt";
const PBKDF2_ROUNDS: u32 = 1003;
const KEY_LEN: usize = 16;
const AES_BLOCK: usize = 16;
const CBC_IV: [u8; AES_BLOCK] = [b' '; AES_BLOCK];

// CommonCrypto 常量（SDK `CommonKeyDerivation.h` / `CommonCryptor.h` / `CommonCryptoError.h`）。
const K_CC_PBKDF2: u32 = 2;
const K_CC_PRF_HMAC_ALG_SHA1: u32 = 1;
#[cfg(test)]
const K_CC_ENCRYPT: u32 = 0;
const K_CC_DECRYPT: u32 = 1;
const K_CC_ALGORITHM_AES: u32 = 0;
const K_CC_OPTION_PKCS7_PADDING: u32 = 1;
const K_CC_SUCCESS: i32 = 0;

extern "C" {
    /// `int CCKeyDerivationPBKDF(CCPBKDFAlgorithm, const char*, size_t, const uint8_t*, size_t,
    /// CCPseudoRandomAlgorithm, unsigned, uint8_t*, size_t)`，在 libSystem（libcommonCrypto）里。
    fn CCKeyDerivationPBKDF(
        algorithm: u32,
        password: *const c_char,
        password_len: usize,
        salt: *const u8,
        salt_len: usize,
        prf: u32,
        rounds: u32,
        derived_key: *mut u8,
        derived_key_len: usize,
    ) -> c_int;

    /// `CCCryptorStatus CCCrypt(CCOperation, CCAlgorithm, CCOptions, const void *key, size_t,
    /// const void *iv, const void *in, size_t, void *out, size_t, size_t *moved)`。
    fn CCCrypt(
        op: u32,
        alg: u32,
        options: u32,
        key: *const c_void,
        key_length: usize,
        iv: *const c_void,
        data_in: *const c_void,
        data_in_length: usize,
        data_out: *mut c_void,
        data_out_available: usize,
        data_out_moved: *mut usize,
    ) -> i32;
}

/// Edge 用户数据根目录（`~/Library/Application Support/Microsoft Edge`）。
pub(super) fn user_data_dir() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("Microsoft Edge"))
}

/// 从钥匙串取「Microsoft Edge Safe Storage」并派生 AES 密钥。会弹系统授权框，调用方须在阻塞线程上调。
/// `Local State` 在 mac 上不参与取密钥（参数只为与 Windows 签名一致）。
pub(super) fn cookie_key(
    _local_state: &serde_json::Value,
) -> Result<[u8; KEY_LEN], EdgeCookieError> {
    let credential = keyring::macos::MacCredential::new_with_target(
        None,
        SAFE_STORAGE_SERVICE,
        SAFE_STORAGE_ACCOUNT,
    )
    .map_err(|e| EdgeCookieError::Unreadable(format!("打开登录钥匙串失败: {e}")))?;
    let password = keyring::Entry::new_with_credential(Box::new(credential))
        .get_secret()
        .map_err(|e| match e {
            keyring::Error::NoEntry => EdgeCookieError::Unreadable(
                "钥匙串里没有「Microsoft Edge Safe Storage」：请先打开一次 Edge 再重试".into(),
            ),
            other => EdgeCookieError::Unreadable(format!(
                "读取钥匙串「Microsoft Edge Safe Storage」失败（可能在授权框里点了拒绝）: {other}"
            )),
        })?;
    derive_key(&password)
}

/// `PBKDF2-HMAC-SHA1(password, "saltysalt", 1003, 16)`。
fn derive_key(password: &[u8]) -> Result<[u8; KEY_LEN], EdgeCookieError> {
    let mut key = [0u8; KEY_LEN];
    // SAFETY: 各指针在调用期间有效，长度与缓冲一致；输出写入本地数组。
    let status = unsafe {
        CCKeyDerivationPBKDF(
            K_CC_PBKDF2,
            password.as_ptr().cast(),
            password.len(),
            PBKDF2_SALT.as_ptr(),
            PBKDF2_SALT.len(),
            K_CC_PRF_HMAC_ALG_SHA1,
            PBKDF2_ROUNDS,
            key.as_mut_ptr(),
            key.len(),
        )
    };
    if status != K_CC_SUCCESS {
        return Err(EdgeCookieError::Unreadable(format!(
            "派生 Edge Cookie 密钥失败（CommonCrypto {status}）"
        )));
    }
    Ok(key)
}

/// AES-128-CBC（IV 16 个空格，PKCS#7）。失败（含填充校验失败，即密钥不对）返回 `None`。
fn aes_cbc(op: u32, key: &[u8; KEY_LEN], input: &[u8]) -> Option<Vec<u8>> {
    let mut out = vec![0u8; input.len() + AES_BLOCK];
    let mut moved = 0usize;
    // SAFETY: key / IV / 输入在调用期间有效；输出缓冲比输入多一个分组（PKCS#7 最多多出一组），
    // CommonCrypto 只写 `out.len()` 以内并把实际长度写进 `moved`。
    let status = unsafe {
        CCCrypt(
            op,
            K_CC_ALGORITHM_AES,
            K_CC_OPTION_PKCS7_PADDING,
            key.as_ptr().cast(),
            key.len(),
            CBC_IV.as_ptr().cast(),
            input.as_ptr().cast(),
            input.len(),
            out.as_mut_ptr().cast(),
            out.len(),
            &mut moved,
        )
    };
    if status != K_CC_SUCCESS || moved > out.len() {
        return None;
    }
    out.truncate(moved);
    Some(out)
}

/// 解出一个 Cookie 值；`None` 表示解不开（非 `v10`、长度不对、密钥不对或不是 UTF-8）。
pub(super) fn decrypt_value(
    key: &[u8; KEY_LEN],
    encrypted: &[u8],
    strip_hash: bool,
) -> Option<String> {
    let body = encrypted.strip_prefix(b"v10")?;
    if body.is_empty() || body.len() % AES_BLOCK != 0 {
        return None;
    }
    let plain = aes_cbc(K_CC_DECRYPT, key, body)?;
    let plain = if strip_hash {
        plain.get(HASH_PREFIX_LEN..)?.to_vec()
    } else {
        plain
    };
    String::from_utf8(plain).ok()
}

/// 单测用：按 Chromium mac 的格式加密（`v10` + AES-128-CBC）。
#[cfg(test)]
fn encrypt_value(key: &[u8; KEY_LEN], plain: &[u8]) -> Vec<u8> {
    let mut out = b"v10".to_vec();
    out.extend(aes_cbc(K_CC_ENCRYPT, key, plain).expect("encrypt"));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(raw: &str) -> Vec<u8> {
        (0..raw.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&raw[i..i + 2], 16).unwrap())
            .collect()
    }

    /// 期望值由 Python `hashlib.pbkdf2_hmac('sha1', b'peanuts', b'saltysalt', 1003, 16)` 算出。
    #[test]
    fn derives_chromium_mac_key() {
        assert_eq!(
            derive_key(b"peanuts").unwrap().to_vec(),
            hex("d9a09d499b4e1b7461f28e67972c6dbd")
        );
    }

    /// 密文由 `openssl enc -aes-128-cbc -K <上面的密钥> -iv 2020…20` 生成，与本实现互相独立。
    #[test]
    fn decrypts_known_v10_values() {
        let key = derive_key(b"peanuts").unwrap();
        let mut plain = b"v10".to_vec();
        plain.extend(hex("36d31c56e4545f3c68c8efddcea0e564"));
        assert_eq!(decrypt_value(&key, &plain, false).as_deref(), Some("token"));

        // 明文前 32 字节是 SHA256(".example.com")（Cookie 库版本 ≥ 24）。
        let mut hashed = b"v10".to_vec();
        hashed.extend(hex(
            "bfd1db3abcef87f1fa5a40b21d11eaaa9a030da41e8699c59583ed42e94a5d1c\
             2884a7b6715b96e214f90cfde948ad0e",
        ));
        assert_eq!(decrypt_value(&key, &hashed, true).as_deref(), Some("token"));
    }

    #[test]
    fn round_trips_and_rejects_bad_input() {
        let key = derive_key(b"secret").unwrap();
        let sealed = encrypt_value(&key, b"session=abc");
        assert_eq!(
            decrypt_value(&key, &sealed, false).as_deref(),
            Some("session=abc")
        );
        // 别的密钥：填充校验失败或得到非 UTF-8，都不能当成功。
        let other = derive_key(b"other").unwrap();
        assert_ne!(
            decrypt_value(&other, &sealed, false).as_deref(),
            Some("session=abc")
        );
        // 非 v10 前缀、空体、长度不是分组整数倍。
        assert_eq!(decrypt_value(&key, b"v20abcdefghijklmnop", false), None);
        assert_eq!(decrypt_value(&key, b"v10", false), None);
        assert_eq!(decrypt_value(&key, b"v10short", false), None);
    }

    #[test]
    fn data_dir_is_under_application_support() {
        let dir = user_data_dir().unwrap();
        assert!(dir.ends_with("Library/Application Support/Microsoft Edge"));
    }
}
