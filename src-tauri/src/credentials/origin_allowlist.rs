//! UB 源站白名单（Q-104）：宿主只把 keyring 里的凭证发往服务器表里已登记的 UB 源站。
//!
//! `credential_device_trust_op` 与 `credential_session_install` 都接收前端传来的 `base_url`，
//! 宿主会带着 keyring 里的凭证（受信设备凭证、refresh token）去请求它。前端一旦被注入，
//! 凭证就可能被发往任意源站，所以两条命令动手前都先过这里，只放行
//! `registered_origins::REGISTERED_UB_ORIGINS`：它由 `scripts/encrypt-servers.mjs` 从服务器表
//! 生成，与前端 `serverRegistry.ts` 是同一张表（防漂移见 `scripts/check-registered-origins.mjs`）。
//!
//! 比对规则：
//! - 用 `url` crate 解析，按源站（scheme + host + port）严格相等比较：默认端口归一
//!   （`https://h:443` 即 `https://h`），host 不区分大小写，路径前缀不限；
//! - 只认 http(s)；带 userinfo（`https://good@evil`、`https://user:pw@host`）一律拒绝；
//! - 本机地址（`127.0.0.1`、`localhost`）没有特殊待遇，只有出现在清单里才放行。

use super::codes::CREDENTIAL_ORIGIN_NOT_REGISTERED;
// 经 `credentials/mod.rs` 取：团队版是生成的 `registered_origins.rs`，个人版是空清单。
use super::REGISTERED_UB_ORIGINS;
use crate::commands::error::SerializableError;
use url::Url;

/// 允许的协议（staging 是 http，生产是 https）。
const ALLOWED_SCHEMES: [&str; 2] = ["http", "https"];
/// 拒绝 `credential_session_install` 时的说明（不回显地址）。
const NOT_REGISTERED_MESSAGE: &str = "baseUrl 不是服务器表里已登记的 UB 源站，宿主拒绝接管会话";

/// 把地址规范成源站 `scheme://host[:port]`；不是 http(s)、没有 host、带 userinfo 或解析失败时返回 `None`。
fn strict_origin(raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;
    let has_host = url.host_str().is_some_and(|host| !host.is_empty());
    let has_userinfo = !url.username().is_empty() || url.password().is_some();
    if !ALLOWED_SCHEMES.contains(&url.scheme()) || !has_host || has_userinfo {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

/// `base_url` 的源站是否在 `allowlist` 里；清单条目同样先规范再比较。
fn origin_listed(base_url: &str, allowlist: &[&str]) -> bool {
    let Some(origin) = strict_origin(base_url) else {
        return false;
    };
    allowlist
        .iter()
        .any(|entry| strict_origin(entry).is_some_and(|listed| listed == origin))
}

/// `base_url`（形如 `{origin}/api/v1`）是否指向已登记的 UB 源站。
pub fn is_registered_ub_origin(base_url: &str) -> bool {
    origin_listed(base_url, REGISTERED_UB_ORIGINS)
}

/// 命令层用：不在名单上时返回 `CREDENTIAL_ORIGIN_NOT_REGISTERED`。
pub fn ensure_registered_ub_origin(base_url: &str) -> Result<(), SerializableError> {
    if is_registered_ub_origin(base_url) {
        return Ok(());
    }
    tracing::warn!(
        code = CREDENTIAL_ORIGIN_NOT_REGISTERED,
        "credential request refused: base url is not a registered UB origin"
    );
    let error = SerializableError::new(CREDENTIAL_ORIGIN_NOT_REGISTERED, NOT_REGISTERED_MESSAGE);
    Err(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试用清单：只用保留域名与文档地址段（RFC 2606 / RFC 5737），与真实服务器表无关。
    const LIST: &[&str] = &[
        "https://ub.example.com",
        "http://ub.example.net:8001",
        "https://192.0.2.10",
    ];

    fn allowed(base_url: &str) -> bool {
        origin_listed(base_url, LIST)
    }

    #[test]
    fn registered_origin_passes() {
        assert!(allowed("https://ub.example.com"));
        assert!(allowed("https://ub.example.com/"));
        assert!(allowed("http://ub.example.net:8001"));
        assert!(allowed("  https://ub.example.com  "));
    }

    #[test]
    fn any_path_prefix_passes() {
        assert!(allowed("https://ub.example.com/api/v1"));
        assert!(allowed("https://ub.example.com/userbackend/api/v1/"));
        assert!(allowed("http://ub.example.net:8001/api/v1?x=1#frag"));
    }

    #[test]
    fn default_port_is_normalized() {
        assert!(allowed("https://ub.example.com:443/api/v1"));
        assert!(origin_listed(
            "http://ub.example.org/api/v1",
            &["http://ub.example.org:80"]
        ));
        assert!(!allowed("https://ub.example.com:80/api/v1"));
    }

    #[test]
    fn unregistered_origin_is_rejected() {
        assert!(!allowed("https://other.example.com/api/v1"));
        assert!(!allowed("https://example.com/api/v1"));
        assert!(!origin_listed("https://ub.example.com/api/v1", &[]));
    }

    #[test]
    fn port_mismatch_is_rejected() {
        assert!(!allowed("https://ub.example.com:8443/api/v1"));
        assert!(!allowed("http://ub.example.net:8002/api/v1"));
        assert!(!allowed("http://ub.example.net/api/v1"));
    }

    #[test]
    fn scheme_mismatch_is_rejected() {
        assert!(!allowed("http://ub.example.com/api/v1"));
        assert!(!allowed("https://ub.example.net:8001/api/v1"));
        assert!(!allowed("ws://ub.example.com/api/v1"));
        assert!(!allowed("ftp://ub.example.com/api/v1"));
    }

    #[test]
    fn userinfo_is_rejected_even_for_registered_host() {
        assert!(!allowed("https://ub.example.com@evil.example.net/api/v1"));
        assert!(!allowed("https://user:pw@ub.example.com/api/v1"));
        assert!(!allowed("https://user@ub.example.com/api/v1"));
        assert!(!allowed("https://:pw@ub.example.com/api/v1"));
        assert!(!allowed(
            "http://ub.example.net:8001@evil.example.net/api/v1"
        ));
    }

    #[test]
    fn host_is_case_insensitive() {
        assert!(allowed("HTTPS://UB.Example.COM/api/v1"));
        assert!(allowed("http://Ub.Example.Net:8001/api/v1"));
        assert!(origin_listed(
            "https://ub.example.com",
            &["https://UB.EXAMPLE.COM"]
        ));
    }

    #[test]
    fn suffix_and_prefix_lookalikes_are_rejected() {
        assert!(!allowed("https://ub.example.com.evil.example.net/api/v1"));
        assert!(!allowed("https://evilub.example.com/api/v1"));
        assert!(!allowed("https://x.ub.example.com/api/v1"));
        assert!(!allowed("https://ub.example.com./api/v1"));
        assert!(!allowed("https://ub.example.co/api/v1"));
    }

    #[test]
    fn ip_and_domain_are_not_interchangeable() {
        assert!(allowed("https://192.0.2.10/api/v1"));
        assert!(!allowed("https://192.0.2.11/api/v1"));
        assert!(!allowed("http://192.0.2.10/api/v1"));
        assert!(!origin_listed(
            "https://192.0.2.10/api/v1",
            &["https://ub.example.com"]
        ));
        assert!(!origin_listed(
            "https://ub.example.com/api/v1",
            &["https://192.0.2.10"]
        ));
    }

    #[test]
    fn loopback_passes_only_when_listed() {
        for loopback in [
            "http://127.0.0.1:5011/api/v1",
            "http://localhost:5011/api/v1",
        ] {
            assert!(!allowed(loopback), "{loopback}");
        }
        let dev = &["http://127.0.0.1:5011"];
        assert!(origin_listed("http://127.0.0.1:5011/api/v1", dev));
        assert!(!origin_listed("http://localhost:5011/api/v1", dev));
        assert!(!origin_listed("http://127.0.0.1:5012/api/v1", dev));
    }

    #[test]
    fn empty_or_invalid_url_is_rejected() {
        for raw in [
            "",
            "   ",
            "not a url",
            "ub.example.com/api/v1",
            "//ub.example.com/api/v1",
            "https://",
            "http://[::1",
            "file:///C:/Windows",
            "javascript:alert(1)",
            "data:text/plain,ub.example.com",
        ] {
            assert!(!allowed(raw), "{raw:?}");
        }
    }

    #[test]
    fn malformed_allowlist_entries_never_match() {
        let list = &["", "ub.example.com", "https://user@ub.example.com"];
        assert!(!origin_listed("https://ub.example.com/api/v1", list));
    }

    #[test]
    fn generated_list_is_canonical_and_self_consistent() {
        for origin in REGISTERED_UB_ORIGINS {
            assert_eq!(strict_origin(origin).as_deref(), Some(*origin));
            assert!(is_registered_ub_origin(&format!("{origin}/api/v1")));
        }
    }

    #[test]
    fn ensure_maps_rejection_to_dedicated_code() {
        let error = ensure_registered_ub_origin("https://unlisted.example.invalid/api/v1")
            .expect_err("unlisted origin must be refused");
        assert_eq!(error.code, CREDENTIAL_ORIGIN_NOT_REGISTERED);
        assert!(!error.retryable);
        assert!(!error.message.contains("example"));
    }
}
