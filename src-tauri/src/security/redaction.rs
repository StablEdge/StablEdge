//! Log redaction helpers for security-sensitive values.
//!
//! P2-5 keeps this module deliberately small: callers still decide what is
//! worth logging, while this helper removes common credential shapes before
//! values reach `tracing`.

use regex::Regex;
use std::fmt::Display;
use std::sync::LazyLock;

const REDACTED: &str = "[REDACTED]";
const EMAIL_REDACTED: &str = "[EMAIL_REDACTED]";
const ELLIPSIS: &str = "...";
const SENSITIVE_KEY_PATTERN: &str = r"access(?:[_-]?token|Token)|refresh(?:[_-]?token|Token)|id(?:[_-]?token|Token)|api(?:[_-]?key|Key)|backend(?:[_-]?token|Token)|auth(?:[_-]?token|Token)|token|secret|password|key";
/// GitHub / GitLab 令牌前缀：按值的形状遮，不依赖字段名。
/// 跨进程常量：值必须与 Python 侧 `python/app/logging_constants.py` 的
/// `PLATFORM_TOKEN_PREFIXES`、前端 `src/platform/redact.ts` 的同名常量逐项一致
/// （`python/app/test_platform_token_prefixes.py` 校验）。
pub const PLATFORM_TOKEN_PREFIXES: [&str; 9] = [
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "gloas-",
    "glrt-",
];
/// 前缀之后的令牌主体：至少 20 位，避免把正文里的 `ghp_x` 这类短词当令牌。
const PLATFORM_TOKEN_BODY_PATTERN: &str = r"[A-Za-z0-9_\-]{20,}";

static PLATFORM_TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| {
    let prefixes = PLATFORM_TOKEN_PREFIXES
        .into_iter()
        .map(regex::escape)
        .collect::<Vec<_>>()
        .join("|");
    Regex::new(&format!(r"\b(?:{prefixes}){PLATFORM_TOKEN_BODY_PATTERN}"))
        .expect("valid platform token regex")
});

static RAW_API_KEY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\bsk-[A-Za-z0-9_-]{20,}\b").expect("valid raw api key redaction regex")
});

static BEARER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{8,}").expect("valid bearer redaction regex")
});

static KEY_VALUE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?ix)
        \b({SENSITIVE_KEY_PATTERN})
        \b
        \s*[:=]\s*
        ["']?
        [^\s"',}}&]+
        "#,
    ))
    .expect("valid key-value redaction regex")
});

static QUERY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)([?&](?:{SENSITIVE_KEY_PATTERN}|authorization)=)[^&\s]+"
    ))
    .expect("valid query redaction regex")
});

static EMAIL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b")
        .expect("valid email redaction regex")
});

/// Redact credential-like values from a string before logging it.
pub fn redact_sensitive(input: impl AsRef<str>) -> String {
    let input = input.as_ref();
    let redacted = PLATFORM_TOKEN_RE.replace_all(input, REDACTED);
    let redacted = RAW_API_KEY_RE.replace_all(&redacted, REDACTED);
    let redacted = BEARER_RE.replace_all(&redacted, format!("Bearer {REDACTED}"));
    let redacted = QUERY_RE.replace_all(&redacted, format!("$1{REDACTED}"));
    let redacted = KEY_VALUE_RE.replace_all(&redacted, format!("$1={REDACTED}"));
    EMAIL_RE.replace_all(&redacted, EMAIL_REDACTED).into_owned()
}

/// Format any displayable value and redact sensitive substrings.
pub fn redact_display(value: impl Display) -> String {
    redact_sensitive(value.to_string())
}

/// OAuth 回调地址（查询串里带 `code`、`state`）：只留 `scheme://host:port/path`，查询串和片段整段
/// 遮掉，用户名密码不留；解析不了的整串遮掉（粘错的东西也可能是任意秘密）。
pub fn redact_callback_url(raw: &str) -> String {
    let Ok(url) = url::Url::parse(raw.trim()) else {
        return REDACTED.to_owned();
    };
    let Some(host) = url.host_str() else {
        return REDACTED.to_owned();
    };
    let port = url
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    let mut kept = format!("{}://{host}{port}{}", url.scheme(), url.path());
    if url.query().is_some() {
        kept.push('?');
        kept.push_str(REDACTED);
    }
    if url.fragment().is_some() {
        kept.push('#');
        kept.push_str(REDACTED);
    }
    kept
}

/// 秘密值（OAuth client secret 等）：只说有没有，不带任何原文字符，也不带长度。
pub fn redact_secret(secret: &str) -> &'static str {
    if secret.is_empty() {
        ""
    } else {
        REDACTED
    }
}

/// Redact first, then truncate. This avoids leaking secrets through prefixes.
pub fn redact_and_truncate(input: impl AsRef<str>, max_chars: usize) -> String {
    let mut redacted = redact_sensitive(input);
    if redacted.chars().count() > max_chars {
        redacted = redacted.chars().take(max_chars).collect::<String>();
        redacted.push_str(ELLIPSIS);
    }
    redacted
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_bearer_tokens_and_query_tokens() {
        let raw = "Authorization: Bearer abc.def.ghi?x=1&access_token=secret-token";
        let out = redact_sensitive(raw);

        assert!(!out.contains("abc.def.ghi"));
        assert!(!out.contains("secret-token"));
        assert!(out.contains("Bearer [REDACTED]"));
        assert!(out.contains("access_token=[REDACTED]"));
    }

    #[test]
    fn redacts_key_value_credentials() {
        let raw = r#"api_key="sk-live-123" refresh_token=rt-456 backend_token:bt-789"#;
        let out = redact_sensitive(raw);

        assert!(!out.contains("sk-live-123"));
        assert!(!out.contains("rt-456"));
        assert!(!out.contains("bt-789"));
        assert!(out.contains("api_key=[REDACTED]"));
        assert!(out.contains("refresh_token=[REDACTED]"));
        assert!(out.contains("backend_token=[REDACTED]"));
    }

    #[test]
    fn redacts_raw_api_keys() {
        let raw = "provider returned sk-1234567890abcdefghijklmnop";
        let out = redact_sensitive(raw);

        assert!(!out.contains("sk-1234567890abcdefghijklmnop"));
        assert!(out.contains("[REDACTED]"));
    }

    #[test]
    fn redacts_camel_case_credentials() {
        let raw = "accessToken=at-123 refreshToken:rt-456 apiKey=sk-live backendToken=bt";
        let out = redact_sensitive(raw);

        assert!(!out.contains("at-123"));
        assert!(!out.contains("rt-456"));
        assert!(!out.contains("sk-live"));
        assert!(!out.contains("bt"));
        assert!(out.contains("accessToken=[REDACTED]"));
        assert!(out.contains("refreshToken=[REDACTED]"));
        assert!(out.contains("apiKey=[REDACTED]"));
        assert!(out.contains("backendToken=[REDACTED]"));
    }

    #[test]
    fn redacts_email_addresses() {
        let out = redact_sensitive("login failed for alice@example.com");

        assert!(!out.contains("alice@example.com"));
        assert!(out.contains("[EMAIL_REDACTED]"));
    }

    #[test]
    fn redacts_every_platform_token_prefix_by_value_shape() {
        let body = "A1b2C3d4E5f6G7h8I9j0_k-L";
        for prefix in PLATFORM_TOKEN_PREFIXES {
            let token = format!("{prefix}{body}");
            let out = redact_sensitive(format!("pushed with {token} done"));

            assert!(!out.contains(&token), "{prefix} leaked: {out}");
            assert_eq!(out, "pushed with [REDACTED] done");
        }
    }

    #[test]
    fn keeps_short_platform_prefix_words() {
        let raw = "ghp_short glpat-abc github_pat_x";

        assert_eq!(redact_sensitive(raw), raw);
    }

    #[test]
    fn callback_urls_keep_only_scheme_host_port_and_path() {
        let raw = "http://127.0.0.1:40500/callback?code=c-123&state=st-456#frag";
        let out = redact_callback_url(raw);

        assert_eq!(out, "http://127.0.0.1:40500/callback?[REDACTED]#[REDACTED]");
        assert!(!out.contains("c-123") && !out.contains("st-456"));
        let with_user = redact_callback_url("https://me:pw@auth.example.com/cb?code=x");
        assert_eq!(with_user, "https://auth.example.com/cb?[REDACTED]");
        assert_eq!(
            redact_callback_url(" http://localhost:8080/cb "),
            "http://localhost:8080/cb"
        );
    }

    #[test]
    fn unparseable_callback_urls_are_redacted_whole() {
        for raw in [
            "code=c-123&state=st-456",
            "not a url",
            "mailto:a-secret-value",
        ] {
            assert_eq!(redact_callback_url(raw), "[REDACTED]", "{raw}");
        }
    }

    #[test]
    fn secrets_never_show_any_character() {
        assert_eq!(redact_secret("s3cr3t-value"), "[REDACTED]");
        assert_eq!(redact_secret(""), "");
    }

    #[test]
    fn truncates_after_redaction() {
        let out = redact_and_truncate("token=super-secret-value trailing text", 16);

        assert!(!out.contains("super-secret-value"));
        assert!(out.ends_with("..."));
    }
}
