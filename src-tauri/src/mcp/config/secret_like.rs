//! 判断变量名 / 值是否像凭据（§7.1 明文密钥、§11.1 凭据模式）。

use super::super::constants_text::{
    CREDENTIAL_NAME_EXACT, CREDENTIAL_NAME_FRAGMENTS, CREDENTIAL_NAME_SUFFIXES,
    SECRET_VALUE_PREFIXES,
};

/// 名字命中 `*_TOKEN` / `*_KEY` / `*_SECRET` / `*PASSWORD*` / `Authorization` 等。
/// 请求头名里的 `-` 视同 `_`（`X-Api-Key` → `X_API_KEY`）。
pub fn is_credential_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase().replace('-', "_");
    CREDENTIAL_NAME_EXACT.contains(&upper.as_str())
        || CREDENTIAL_NAME_SUFFIXES
            .iter()
            .any(|suffix| upper.ends_with(suffix))
        || CREDENTIAL_NAME_FRAGMENTS
            .iter()
            .any(|fragment| upper.contains(fragment))
}

/// 值以 `Bearer ` / `Basic ` / `Token ` 开头。
pub fn is_secret_value(value: &str) -> bool {
    let lower = value.trim_start().to_ascii_lowercase();
    SECRET_VALUE_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

/// 钥匙串 slot 名：大写、`-` 换成 `_`，其他非法字符换成 `_`。
pub fn secret_slot(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_patterns() {
        for name in [
            "GITHUB_TOKEN",
            "openai_api_key",
            "X-Api-Key",
            "DB_PASSWORD",
            "Authorization",
        ] {
            assert!(is_credential_name(name), "{name}");
        }
        for name in ["LOG_LEVEL", "PATH", "KEYBOARD"] {
            assert!(!is_credential_name(name), "{name}");
        }
        assert!(is_secret_value("Bearer abc"));
        assert!(!is_secret_value("info"));
        assert_eq!(secret_slot("X-Api-Key"), "X_API_KEY");
    }
}
