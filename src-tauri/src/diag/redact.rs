//! 日志包专用脱敏：在 [`redact_sensitive`] 之上再遮 Cookie / Authorization 等请求头值
//! 与路径里的系统用户名。日志本身已脱敏过一遍，这里是打包出本机前的第二道。

use std::sync::LazyLock;

use regex::Regex;

use super::constants::{REDACTED, USER_PLACEHOLDER};
use crate::security::redaction::redact_sensitive;

/// `Cookie: …` / `Set-Cookie=…` / `Authorization: Basic …` / `"cookie": "…"` 等：遮到行尾或引号。
static HEADER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(\b(?:set-cookie|cookie|proxy-authorization|authorization|x-api-key)\b["']?\s*[:=]\s*["']?)[^"'\r\n]+"#,
    )
    .expect("valid header redaction regex")
});

/// `C:\Users\<name>`（含 JSON 里转义成 `\\` 的形式与正斜杠形式）。
static WINDOWS_USER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b([a-z]:[\\/]+users[\\/]+)[^\\/"'\s]+"#)
        .expect("valid windows user path regex")
});

/// `/Users/<name>` / `/home/<name>`。
static POSIX_USER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(/(?:Users|home)/)[^/"'\s]+"#).expect("valid posix user path regex")
});

/// 打包前对单个文件文本做完整脱敏。
pub(super) fn redact_bundle_text(input: &str) -> String {
    let redacted = redact_sensitive(input);
    let redacted = HEADER_RE.replace_all(&redacted, format!("${{1}}{REDACTED}"));
    let redacted = WINDOWS_USER_RE.replace_all(&redacted, format!("${{1}}{USER_PLACEHOLDER}"));
    POSIX_USER_RE
        .replace_all(&redacted, format!("${{1}}{USER_PLACEHOLDER}"))
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_cookie_and_authorization_headers() {
        let raw = "Cookie: sid=abc123; theme=dark\nset-cookie=session=zzz\n\
                   Authorization: Basic dXNlcjpwYXNz\n{\"cookie\":\"q=1\"}";
        let out = redact_bundle_text(raw);
        for secret in ["abc123", "zzz", "dXNlcjpwYXNz", "q=1"] {
            assert!(!out.contains(secret), "{secret} leaked: {out}");
        }
        assert!(out.contains(REDACTED));
    }

    #[test]
    fn redacts_tokens_via_shared_rules() {
        let out =
            redact_bundle_text("Bearer abcdefghijklmnop access_token=xyz sk-1234567890abcdefghijk");
        assert!(!out.contains("abcdefghijklmnop"));
        assert!(!out.contains("xyz"));
        assert!(!out.contains("sk-1234567890abcdefghijk"));
    }

    #[test]
    fn replaces_user_names_in_paths() {
        let raw = r#"open C:\Users\alice\AppData x "D:\\Users\\bob\\a" c:/users/carol/x /Users/dave/Library /home/erin/.cfg"#;
        let out = redact_bundle_text(raw);
        for name in ["alice", "bob", "carol", "dave", "erin"] {
            assert!(!out.contains(name), "{name} leaked: {out}");
        }
        assert!(out.contains(r"C:\Users\[USER]\AppData"));
    }

    #[test]
    fn leaves_ordinary_lines_alone() {
        let line = "2025-01-01 INFO sidecar ready port=1234";
        assert_eq!(redact_bundle_text(line), line);
    }
}
