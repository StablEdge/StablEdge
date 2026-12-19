//! 只读导入本机 Microsoft Edge 的 Cookie（`ask` 模式下用户为某站点选了「系统 Edge」时）。
//!
//! Edge 把 Cookie 存在 `User Data/<profile>/Network/Cookies`（SQLite），值用 AES-256-GCM
//! 加密，密钥在 `User Data/Local State` 的 `os_crypt.encrypted_key`，由 DPAPI 绑定当前
//! Windows 用户。边界：
//! - Edge 运行时独占打开 Cookie 库，复制失败即 [`EdgeCookieError::Locked`]，由用户先关 Edge；
//!   复制时连同 `-wal` 一起（见 [`db_copy`]）；
//! - `v20` 前缀（应用绑定加密，新版 Edge 的默认）本进程解不开，跳过并计数，计入注入摘要；
//!   所以这条路实际只对旧版（`v10` / `v11`）Cookie 有效，是降级来源；
//! - 只读、不回写，只取覆盖目标主机的 Cookie，不碰密码等其它数据。
//!
//! macOS（保护清单 §85）：数据目录、取密钥与单条解密见 [`macos`]（钥匙串 + PBKDF2 +
//! AES-128-CBC，会弹钥匙串授权框），其余流程与 Windows 共用。

mod db_copy;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos::{cookie_key, decrypt_value as decrypt_cookie, user_data_dir};

use super::cookies::{cookie_covers_host, CookieRecord};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use db_copy::copy_cookie_db;
use std::path::{Path, PathBuf};

/// 系统 Edge 对某个主机能否提供登录态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeAvailability {
    /// 没装 Edge，或 Edge 里没有该站点的 Cookie。
    Unavailable,
    /// Edge 里有该站点的 Cookie，可以导入。
    Available,
    /// Edge 正在运行，Cookie 库被占用，读不到也判断不了。
    Locked,
}

impl EdgeAvailability {
    pub fn wire(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Available => "available",
            Self::Locked => "locked",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EdgeCookieError {
    NotInstalled,
    Locked,
    Unreadable(String),
    /// 当前平台不支持（见 [`supported_on_this_platform`]）。
    Unsupported,
}

/// 「读取本机 Edge 登录态」在当前平台是否可用。
///
/// macOS 曾不可用（M3），§85 补上了：数据在 `~/Library/Application Support/Microsoft Edge`，
/// 密钥在钥匙串「Microsoft Edge Safe Storage」里（PBKDF2 + AES-128-CBC），导入时会弹钥匙串授权框
/// （见 [`macos`]）。保留这个开关与 [`EdgeCookieError::Unsupported`]，将来哪个平台要关掉只改这里。
pub const fn supported_on_this_platform() -> bool {
    true
}

impl std::fmt::Display for EdgeCookieError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotInstalled => f.write_str("本机没有找到 Microsoft Edge 的用户数据"),
            Self::Locked => f.write_str("Edge 正在运行，Cookie 文件被占用：请完全关闭 Edge 后重试"),
            Self::Unreadable(e) => write!(f, "读取 Edge Cookie 失败: {e}"),
            Self::Unsupported => f.write_str("当前平台暂不支持读取本机 Edge 的登录态"),
        }
    }
}

/// 一次导入的结果。
#[derive(Debug, Default)]
pub struct EdgeImport {
    pub cookies: Vec<CookieRecord>,
    /// 应用绑定加密（`v20`）等解不开而跳过的条数。
    pub skipped: usize,
}

/// 单测固定 [`probe`] 的结果，不去读开发机上真实的 Edge。
#[cfg(test)]
pub(crate) static PROBE_OVERRIDE: std::sync::Mutex<Option<EdgeAvailability>> =
    std::sync::Mutex::new(Some(EdgeAvailability::Unavailable));

/// Chromium 时间戳（1601-01-01 起的微秒）与 Unix 秒的差。
const WINDOWS_EPOCH_OFFSET_SECS: i64 = 11_644_473_600;
/// Cookie 库从该版本起，明文前缀 32 字节为 `SHA256(host_key)`。
const HASH_PREFIX_DB_VERSION: i64 = 24;
const HASH_PREFIX_LEN: usize = 32;

#[cfg(not(target_os = "macos"))]
fn user_data_dir() -> Option<PathBuf> {
    Some(
        dirs::data_local_dir()?
            .join("Microsoft")
            .join("Edge")
            .join("User Data"),
    )
}

/// `Local State` 里最近使用的 profile 目录名，缺省 `Default`。
fn last_used_profile(local_state: &serde_json::Value) -> String {
    local_state
        .pointer("/profile/last_used")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty() && !s.contains(['/', '\\', '.']))
        .unwrap_or("Default")
        .to_string()
}

/// `os_crypt.encrypted_key`：base64 解码并去掉 `DPAPI` 前缀，得到仍被 DPAPI 保护的密钥。
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn wrapped_key(local_state: &serde_json::Value) -> Result<Vec<u8>, String> {
    let encoded = local_state
        .pointer("/os_crypt/encrypted_key")
        .and_then(serde_json::Value::as_str)
        .ok_or("Local State 缺少 os_crypt.encrypted_key")?;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|e| format!("encrypted_key 不是合法 base64: {e}"))?;
    raw.strip_prefix(b"DPAPI")
        .map(<[u8]>::to_vec)
        .ok_or_else(|| "encrypted_key 缺少 DPAPI 前缀".to_string())
}

/// 解出一个 Cookie 值；`None` 表示这一格式本进程解不开（如 `v20`）。
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn decrypt_value(key: &[u8; 32], encrypted: &[u8], strip_hash: bool) -> Option<String> {
    let body = encrypted
        .strip_prefix(b"v10")
        .or_else(|| encrypted.strip_prefix(b"v11"))?;
    if body.len() < 12 {
        return None;
    }
    let (nonce, cipher_text) = body.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    let plain = cipher.decrypt(Nonce::from_slice(nonce), cipher_text).ok()?;
    let plain = if strip_hash {
        plain.get(HASH_PREFIX_LEN..)?.to_vec()
    } else {
        plain
    };
    String::from_utf8(plain).ok()
}

/// Chromium 时间戳 → Unix 秒；`0` 是会话 Cookie。
pub(crate) fn chromium_time_to_unix(micros: i64) -> Option<f64> {
    (micros > 0).then(|| micros as f64 / 1_000_000.0 - WINDOWS_EPOCH_OFFSET_SECS as f64)
}

/// `cookies.samesite` 列：-1 未指定、0 None、1 Lax、2 Strict。
pub(crate) fn same_site_of(raw: i64) -> Option<String> {
    match raw {
        0 => Some("None".into()),
        1 => Some("Lax".into()),
        2 => Some("Strict".into()),
        _ => None,
    }
}

struct EdgeProfile {
    local_state: serde_json::Value,
    profile_dir: PathBuf,
}

fn locate_profile() -> Result<EdgeProfile, EdgeCookieError> {
    let root = user_data_dir().ok_or(EdgeCookieError::NotInstalled)?;
    let raw = std::fs::read(root.join("Local State")).map_err(|_| EdgeCookieError::NotInstalled)?;
    let local_state: serde_json::Value =
        serde_json::from_slice(&raw).map_err(|e| EdgeCookieError::Unreadable(e.to_string()))?;
    let profile_dir = root.join(last_used_profile(&local_state));
    Ok(EdgeProfile {
        local_state,
        profile_dir,
    })
}

struct Row {
    host_key: String,
    name: String,
    value: String,
    encrypted: Vec<u8>,
    path: String,
    expires_utc: i64,
    secure: bool,
    http_only: bool,
    same_site: i64,
}

fn read_rows(db: &Path, host: &str) -> Result<(Vec<Row>, i64), EdgeCookieError> {
    let unreadable = |e: rusqlite::Error| EdgeCookieError::Unreadable(e.to_string());
    let conn =
        rusqlite::Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(unreadable)?;
    let version: i64 = conn
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |r| {
            r.get::<_, String>(0)
        })
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let mut stmt = conn
        .prepare(
            "SELECT host_key, name, value, encrypted_value, path, expires_utc, \
             is_secure, is_httponly, samesite FROM cookies",
        )
        .map_err(unreadable)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Row {
                host_key: r.get(0)?,
                name: r.get(1)?,
                value: r.get(2)?,
                encrypted: r.get(3)?,
                path: r.get(4)?,
                expires_utc: r.get(5)?,
                secure: r.get::<_, i64>(6)? != 0,
                http_only: r.get::<_, i64>(7)? != 0,
                same_site: r.get(8)?,
            })
        })
        .map_err(unreadable)?
        .filter_map(Result::ok)
        .filter(|row| cookie_covers_host(&row.host_key, host))
        .collect();
    Ok((rows, version))
}

/// 不解密、只看 Edge 里有没有覆盖 `host` 的 Cookie（决定是否把「系统 Edge」放进询问卡）。
pub fn probe(host: &str) -> EdgeAvailability {
    #[cfg(test)]
    if let Some(fixed) = *PROBE_OVERRIDE.lock().unwrap() {
        return fixed;
    }
    if !supported_on_this_platform() {
        return EdgeAvailability::Unavailable;
    }
    let Ok(profile) = locate_profile() else {
        return EdgeAvailability::Unavailable;
    };
    match copy_cookie_db(&profile.profile_dir) {
        Ok(copy) => match read_rows(&copy.0, host) {
            Ok((rows, _)) if !rows.is_empty() => EdgeAvailability::Available,
            _ => EdgeAvailability::Unavailable,
        },
        Err(EdgeCookieError::Locked) => EdgeAvailability::Locked,
        Err(_) => EdgeAvailability::Unavailable,
    }
}

/// 读取并解密 Edge 里覆盖 `host` 的 Cookie。
pub fn import_for_host(host: &str) -> Result<EdgeImport, EdgeCookieError> {
    if !supported_on_this_platform() {
        return Err(EdgeCookieError::Unsupported);
    }
    let profile = locate_profile()?;
    let copy = copy_cookie_db(&profile.profile_dir)?;
    let (rows, version) = read_rows(&copy.0, host)?;
    if rows.is_empty() {
        return Ok(EdgeImport::default());
    }
    let key = cookie_key(&profile.local_state)?;
    let strip_hash = version >= HASH_PREFIX_DB_VERSION;
    let mut out = EdgeImport::default();
    for row in rows {
        let value = if row.encrypted.is_empty() {
            Some(row.value)
        } else {
            decrypt_cookie(&key, &row.encrypted, strip_hash)
        };
        let Some(value) = value else {
            out.skipped += 1;
            continue;
        };
        out.cookies.push(CookieRecord {
            name: row.name,
            value,
            domain: row.host_key,
            path: row.path,
            expires: chromium_time_to_unix(row.expires_utc),
            http_only: row.http_only,
            secure: row.secure,
            same_site: same_site_of(row.same_site),
            partition_key: None,
        });
    }
    Ok(out)
}

/// 取解密密钥：`Local State` 里的密钥经 DPAPI 解开（macOS 见 [`macos::cookie_key`]）。
#[cfg(not(target_os = "macos"))]
fn cookie_key(local_state: &serde_json::Value) -> Result<[u8; 32], EdgeCookieError> {
    let wrapped = wrapped_key(local_state).map_err(EdgeCookieError::Unreadable)?;
    unprotect_key(&wrapped)
}

#[cfg(not(target_os = "macos"))]
fn decrypt_cookie(key: &[u8; 32], encrypted: &[u8], strip_hash: bool) -> Option<String> {
    decrypt_value(key, encrypted, strip_hash)
}

#[cfg(windows)]
fn unprotect_key(wrapped: &[u8]) -> Result<[u8; 32], EdgeCookieError> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};

    let input = CRYPT_INTEGER_BLOB {
        cbData: wrapped.len() as u32,
        pbData: wrapped.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // SAFETY: 输入缓冲在调用期间有效；输出由 DPAPI 分配，读完立即 LocalFree。
    let ok = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err(EdgeCookieError::Unreadable(format!(
            "DPAPI 解密 Edge 密钥失败: {}",
            std::io::Error::last_os_error()
        )));
    }
    // SAFETY: DPAPI 保证 pbData 指向 cbData 字节。
    let bytes =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        LocalFree(output.pbData.cast());
    }
    bytes
        .try_into()
        .map_err(|_| EdgeCookieError::Unreadable("Edge 密钥长度不是 32 字节".into()))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn unprotect_key(_wrapped: &[u8]) -> Result<[u8; 32], EdgeCookieError> {
    Err(EdgeCookieError::NotInstalled)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encrypt(key: &[u8; 32], plain: &[u8]) -> Vec<u8> {
        let nonce = [9u8; 12];
        let cipher = Aes256Gcm::new_from_slice(key).unwrap();
        let mut out = b"v10".to_vec();
        out.extend_from_slice(&nonce);
        out.extend(cipher.encrypt(Nonce::from_slice(&nonce), plain).unwrap());
        out
    }

    /// macOS 也支持（§85）；「不支持」文案不再点名 macOS。
    #[test]
    fn import_is_supported_on_desktop_platforms() {
        assert!(supported_on_this_platform());
        assert!(!EdgeCookieError::Unsupported.to_string().contains("macOS"));
    }

    #[test]
    fn decrypts_v10_values_with_and_without_hash_prefix() {
        let key = [3u8; 32];
        assert_eq!(
            decrypt_value(&key, &encrypt(&key, b"token"), false).as_deref(),
            Some("token")
        );
        let mut hashed = vec![0u8; HASH_PREFIX_LEN];
        hashed.extend_from_slice(b"token");
        assert_eq!(
            decrypt_value(&key, &encrypt(&key, &hashed), true).as_deref(),
            Some("token")
        );
    }

    #[test]
    fn app_bound_and_corrupt_values_are_skipped() {
        let key = [3u8; 32];
        assert_eq!(decrypt_value(&key, b"v20abcdefghijklmnop", false), None);
        assert_eq!(decrypt_value(&key, b"v10short", false), None);
        let other = [4u8; 32];
        assert_eq!(decrypt_value(&other, &encrypt(&key, b"x"), false), None);
    }

    #[test]
    fn wrapped_key_strips_dpapi_prefix() {
        let encoded = base64::engine::general_purpose::STANDARD.encode(b"DPAPIsecret");
        let state = serde_json::json!({ "os_crypt": { "encrypted_key": encoded } });
        assert_eq!(wrapped_key(&state).unwrap(), b"secret");
        let bad = base64::engine::general_purpose::STANDARD.encode(b"secret");
        assert!(wrapped_key(&serde_json::json!({ "os_crypt": { "encrypted_key": bad } })).is_err());
    }

    #[test]
    fn converts_time_same_site_and_profile_name() {
        assert_eq!(chromium_time_to_unix(0), None);
        let micros = (WINDOWS_EPOCH_OFFSET_SECS + 10) * 1_000_000;
        assert_eq!(chromium_time_to_unix(micros), Some(10.0));
        assert_eq!(same_site_of(1).as_deref(), Some("Lax"));
        assert_eq!(same_site_of(-1), None);
        let state = serde_json::json!({ "profile": { "last_used": "Profile 1" } });
        assert_eq!(last_used_profile(&state), "Profile 1");
        let evil = serde_json::json!({ "profile": { "last_used": "..\\x" } });
        assert_eq!(last_used_profile(&evil), "Default");
    }
}
