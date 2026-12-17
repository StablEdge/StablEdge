//! 中转白名单。用户 11-09 定：不再支持自定义中转，只走内置的 [`DEFAULT_RELAY_URL`]。
//!
//! 生产代码只传 `&[DEFAULT_RELAY_URL]`，不另建列表；测试可以注入 mock 地址。比较前先规范化：
//! scheme 和 host 转小写、去掉末尾 `/`。端口和路径照常参与比较，所以 http 与 https、子域、
//! 不同端口都不算同一个中转。
//!
//! [`DEFAULT_RELAY_URL`]: super::constants::DEFAULT_RELAY_URL

/// 句柄指向的中转不在白名单、本条推送放弃时，`SendOutcome::Dropped` 带的原因。
pub const RELAY_NOT_ALLOWED: &str = "relay_not_allowed";
/// 地址解析不出 host 时，日志里用这个占位。
const UNKNOWN_HOST: &str = "-";

/// 规范形式 `scheme://host[:port][path]`。带账号、查询或片段的地址不算合法中转，返回 `None`。
fn canonical(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url.trim()).ok()?;
    let extras = !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some();
    if extras {
        return None;
    }
    // url crate 已经把 scheme 和 http(s) 的 host 转成小写，并去掉了默认端口。
    let host = parsed.host_str()?;
    let port = parsed
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    let path = parsed.path().trim_end_matches('/');
    Some(format!("{}://{host}{port}{path}", parsed.scheme()))
}

/// `url` 规范化后是否等于 `allowed` 里的某一项。
pub fn relay_allowed(url: &str, allowed: &[&str]) -> bool {
    canonical(url).is_some_and(|url| {
        allowed
            .iter()
            .any(|item| canonical(item).as_deref() == Some(url.as_str()))
    })
}

/// 日志里只写 host，不写完整地址。
pub fn log_host(url: &str) -> String {
    url::Url::parse(url.trim())
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_owned))
        .unwrap_or_else(|| UNKNOWN_HOST.to_owned())
}

/// 只收 https 基础地址：不带路径、查询、片段与账号；去掉末尾 `/`；不超过二维码 `r` 上限。
/// 从 `relay_settings` 挪来（方案 C 第 2 步）：纯终端宿主起中转也要它，设置命令只在图形版里编。
pub fn normalize_relay_url(raw: &str) -> Option<String> {
    use super::constants::{HTTPS_SCHEME, RELAY_URL_MAX_CHARS};
    let trimmed = raw.trim().trim_end_matches('/');
    let url = url::Url::parse(trimmed).ok()?;
    let plain = url.scheme() == HTTPS_SCHEME
        && url.fragment().is_none()
        && url.password().is_none()
        && super::dial::Endpoint::parse(trimmed).is_some();
    (plain && trimmed.chars().count() <= RELAY_URL_MAX_CHARS).then(|| trimmed.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALLOWED: &str = "https://relay.example.test";

    #[test]
    fn case_and_trailing_slash_are_normalized() {
        for same in [
            ALLOWED,
            "https://relay.example.test/",
            " https://relay.example.test// ",
            "HTTPS://Relay.Example.TEST",
            "https://relay.example.test:443",
        ] {
            assert!(relay_allowed(same, &[ALLOWED]), "{same}");
        }
        assert!(relay_allowed(ALLOWED, &["HTTPS://RELAY.EXAMPLE.TEST/"]));
    }

    #[test]
    fn scheme_host_and_port_must_match_exactly() {
        for other in [
            "http://relay.example.test",
            "wss://relay.example.test",
            "https://evil.relay.example.test",
            "https://relay.example.test.evil.com",
            "https://example.test",
            "https://relay.example.test:8443",
            "https://relay.example.test/v1",
            "https://user@relay.example.test",
            "https://relay.example.test?x=1",
            "relay.example.test",
            "",
        ] {
            assert!(!relay_allowed(other, &[ALLOWED]), "{other}");
        }
        assert!(
            !relay_allowed(ALLOWED, &[]),
            "empty allowlist allows nothing"
        );
        assert!(!relay_allowed(ALLOWED, &["not a url"]));
    }

    #[test]
    fn injected_allowlists_are_honoured() {
        let mock = "http://127.0.0.1:9000";
        assert!(relay_allowed("http://127.0.0.1:9000/", &[ALLOWED, mock]));
        assert!(!relay_allowed("http://127.0.0.1:9001", &[ALLOWED, mock]));
    }

    #[test]
    fn logs_carry_only_the_host() {
        assert_eq!(
            log_host("https://Relay.Example.test:8443/x"),
            "relay.example.test"
        );
        assert_eq!(log_host("not a url"), UNKNOWN_HOST);
    }
}
