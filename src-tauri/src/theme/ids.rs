//! 主题 id、暂存目录后缀、哈希的生成与校验。

use super::codes;
use super::constants::{THEME_ID_HEX_LEN, THEME_ID_PREFIX};
use super::error::{ThemeError, ThemeResult};
use rand::RngCore;

#[cfg(feature = "gui")]
const SHA256_HEX_LEN: usize = 64;

/// `len` 位小写十六进制随机串（OS 随机源）。
pub fn random_hex(len: usize) -> String {
    let mut bytes = vec![0u8; len.div_ceil(2)];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let mut out = to_hex(&bytes);
    out.truncate(len);
    out
}

pub fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[cfg(feature = "gui")]
pub fn new_theme_id() -> String {
    format!("{THEME_ID_PREFIX}{}", random_hex(THEME_ID_HEX_LEN))
}

fn is_lower_hex(value: &str) -> bool {
    value
        .chars()
        .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

/// 命令和网关收到的主题 id 只认宿主生成的形状，防路径注入。
pub fn validate_theme_id(theme_id: &str) -> ThemeResult<()> {
    let valid = theme_id
        .strip_prefix(THEME_ID_PREFIX)
        .is_some_and(|hex| hex.len() == THEME_ID_HEX_LEN && is_lower_hex(hex));
    if valid {
        Ok(())
    } else {
        Err(ThemeError::new(codes::ID_INVALID, "主题 id 不合法"))
    }
}

/// 资源哈希：64 位小写十六进制。
#[cfg(feature = "gui")]
pub fn validate_asset_hash(hash: &str) -> ThemeResult<()> {
    if hash.len() == SHA256_HEX_LEN && is_lower_hex(hash) {
        Ok(())
    } else {
        Err(ThemeError::new(
            codes::ASSET_NOT_IN_MANIFEST,
            "资源哈希不合法",
        ))
    }
}

#[cfg(all(test, feature = "gui"))]
mod tests {
    use super::*;

    #[test]
    fn generated_ids_validate_and_foreign_ones_do_not() {
        let id = new_theme_id();
        assert_eq!(id.len(), 1 + THEME_ID_HEX_LEN);
        assert!(validate_theme_id(&id).is_ok());
        for bad in [
            "",
            "t123",
            "../t0123456789abcdef",
            "T0123456789abcdef",
            "t0123456789abcdeg",
        ] {
            assert_eq!(validate_theme_id(bad).unwrap_err().code, codes::ID_INVALID);
        }
        assert!(validate_asset_hash(&"a".repeat(SHA256_HEX_LEN)).is_ok());
        assert!(validate_asset_hash("../x").is_err());
    }
}
